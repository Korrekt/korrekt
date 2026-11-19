import http2 from "node:http2";

import { decodeGrpcMessage, EnrouteError } from "./status";
import { metrics } from "../../lib/metrics";

/**
 * A unary/streaming gRPC client, hand-rolled on `node:http2` (D16).
 *
 * Bun ships no gRPC client and `@grpc/grpc-js` is a large dependency for a
 * protocol this small. The parts we own are framing, deadlines, status
 * mapping, and the two places Enroute puts a status: trailers for an ordinary
 * answer, response headers for a trailers-only failure.
 *
 * Server streaming is a sequence of length-prefixed messages on one stream.
 * `stream` folds them through a callback; callers that only want an array do
 * the folding themselves.
 */

export interface GrpcCallOptions {
  /** Deadline in milliseconds. Enroute's own default hook timeout is 10s. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GrpcChannel {
  unary(path: string, message: Uint8Array, options?: GrpcCallOptions): Promise<Uint8Array>;
  stream(
    path: string,
    message: Uint8Array,
    onMessage: (message: Uint8Array) => void,
    options?: GrpcCallOptions,
  ): Promise<void>;
  close(): void;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** 1-byte compressed flag, 4-byte big-endian length, then the message. */
export function frame(message: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + message.length);
  new DataView(out.buffer).setUint32(1, message.length, false);
  out.set(message, 5);
  return out;
}

/** Drain every complete frame from `buffer`, returning the incomplete tail. */
export function drainFrames(
  buffer: Uint8Array,
  onFrame: (message: Uint8Array) => void,
): Uint8Array {
  let offset = 0;

  while (buffer.length - offset >= 5) {
    const view = new DataView(buffer.buffer, buffer.byteOffset + offset, 5);
    const compressed = view.getUint8(0);
    const length = view.getUint32(1, false);

    if (buffer.length - offset - 5 < length) break;
    if (compressed !== 0) {
      throw new EnrouteError(13, "compressed gRPC frames are not supported");
    }

    onFrame(buffer.subarray(offset + 5, offset + 5 + length));
    offset += 5 + length;
  }

  return buffer.subarray(offset);
}

function headerValue(
  headers: http2.IncomingHttpHeaders | undefined,
  name: string,
): string | undefined {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

export function createGrpcChannel(address: string): GrpcChannel {
  const url = address.startsWith("http") ? address : `http://${address}`;
  let session: http2.ClientHttp2Session | undefined;

  function connect(): http2.ClientHttp2Session {
    if (session && !session.closed && !session.destroyed) return session;

    let next: http2.ClientHttp2Session;
    try {
      next = http2.connect(url);
    } catch (error) {
      throw new EnrouteError(14, `cannot connect to ${url}: ${(error as Error).message}`);
    }

    next.on("error", () => {
      if (session === next) session = undefined;
    });
    next.on("goaway", () => {
      if (session === next) session = undefined;
      next.close();
    });
    next.on("close", () => {
      if (session === next) session = undefined;
    });

    session = next;
    return next;
  }

  async function call(
    path: string,
    message: Uint8Array,
    onMessage: (message: Uint8Array) => void,
    options: GrpcCallOptions = {},
  ): Promise<void> {
    const connection = connect();
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const started = performance.now();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: () => void = () => {};

      const finish = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        metrics.increment("korrekt_grpc_calls_total", {
          method: path,
          status: error instanceof EnrouteError ? String(error.code) : "0",
        });
        metrics.observe("korrekt_grpc_call_duration_ms", performance.now() - started, {
          method: path,
        });
        if (error) reject(error);
        else resolve();
      };

      const onAbortHandler = (): void => {
        request.close(http2.constants.NGHTTP2_CANCEL);
        finish(new EnrouteError(1, "cancelled"));
      };
      onAbort = onAbortHandler;

      let request: http2.ClientHttp2Stream;
      try {
        request = connection.request({
          ":method": "POST",
          ":path": path,
          "content-type": "application/grpc+proto",
          te: "trailers",
          "grpc-timeout": `${Math.max(1, Math.ceil(timeoutMs))}m`,
          "user-agent": "korrekt/0.0.0",
        });
      } catch (error) {
        finish(new EnrouteError(14, (error as Error).message));
        return;
      }

      let responseHeaders: http2.IncomingHttpHeaders | undefined;
      let trailers: http2.IncomingHttpHeaders | undefined;
      let pending = BunBuffer.alloc(0);

      timer = setTimeout(() => {
        request.close(http2.constants.NGHTTP2_CANCEL);
        finish(new EnrouteError(4, `deadline exceeded after ${timeoutMs}ms`));
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });

      request.on("response", (headers) => {
        responseHeaders = headers;
      });

      request.on("trailers", (received) => {
        trailers = received;
      });

      request.on("data", (chunk: Buffer) => {
        pending = BunBuffer.concat([pending, chunk]);
        try {
          pending = drainFrames(pending, onMessage);
        } catch (error) {
          request.close(http2.constants.NGHTTP2_CANCEL);
          finish(error);
        }
      });

      request.on("end", () => {
        try {
          const status =
            headerValue(trailers, "grpc-status") ??
            headerValue(responseHeaders, "grpc-status");

          if (status === undefined) {
            throw new EnrouteError(13, "response carried no grpc-status");
          }
          if (status !== "0") {
            const message =
              headerValue(trailers, "grpc-message") ??
              headerValue(responseHeaders, "grpc-message");
            throw new EnrouteError(Number(status), decodeGrpcMessage(message));
          }
          if (pending.length !== 0) {
            throw new EnrouteError(13, "response ended inside a gRPC frame");
          }

          finish();
        } catch (error) {
          finish(error);
        }
      });

      request.on("error", (error) => {
        finish(new EnrouteError(14, error.message));
      });
      request.on("aborted", () => {
        finish(new EnrouteError(1, "stream aborted"));
      });

      request.end(frame(message));
    });
  }

  return {
    async unary(path, message, options) {
      const messages: Uint8Array[] = [];
      await call(path, message, (answer) => messages.push(answer), options);

      if (messages.length > 1) {
        throw new EnrouteError(13, `unary call returned ${messages.length} messages`);
      }
      return messages[0] ?? new Uint8Array(0);
    },

    stream(path, message, onMessage, options) {
      return call(path, message, onMessage, options);
    },

    close() {
      session?.close();
      session = undefined;
    },
  };
}

/** `Buffer` without the Node global, so Bun's types stay honest. */
const BunBuffer = {
  alloc(length: number): Uint8Array {
    return new Uint8Array(length);
  },
  concat(chunks: Uint8Array[]): Uint8Array {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  },
};
