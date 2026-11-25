import { log } from "../lib/logger";
import type { ObjectStore, StoredObject } from "./objects";

/**
 * An S3 client for Korrekt's own bucket (0024).
 *
 * SigV4 is implemented here rather than through a package: it is a hash over a string
 * this file builds, and the dependency budget is a real constraint (AGENTS.md). The
 * signer is tested against the published AWS example, not against its own output.
 *
 * Downloads never presign: every read is streamed through Korrekt's own route, so a URL a
 * browser holds cannot outlive the session that was allowed to have it.
 */

export interface S3Options {
  /** Base URL, e.g. `http://objects:7070` or `https://s3.us-east-1.amazonaws.com`. */
  endpoint: string;
  bucket: string;
  region: string;
  accessKey: string;
  secretKey: string;
  /** Key prefix inside the bucket, with no leading slash and an optional trailing one. */
  prefix?: string;
  /** Path-style addressing (`/bucket/key`) is the norm for a self-hosted backend. */
  forcePathStyle?: boolean;
  /** At or above this many bytes, an upload uses multipart with parts of this size. */
  multipartThreshold?: number;
  fetch?: typeof fetch;
  now?: () => Date;
}

export class S3Error extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "S3Error";
    this.status = status;
  }
}

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MIN_PART_SIZE = 5 * 1024 * 1024;
const DEFAULT_MULTIPART_THRESHOLD = 64 * 1024 * 1024;

function sha256Hex(data: Uint8Array | string): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

/** HMAC-SHA256: `Bun.CryptoHasher` takes the key as its second argument. */
function hmac(key: Uint8Array | string, data: string): Uint8Array {
  return new Bun.CryptoHasher("sha256", key).update(data).digest();
}

/**
 * RFC 3986, which is what SigV4 signs. `encodeURIComponent` leaves `!*'()` alone and AWS
 * does not, so those four are escaped by hand.
 */
function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!*'()]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export interface SignInput {
  method: string;
  url: URL;
  /** Headers to sign, any case. `host` is added from the URL when absent. */
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKey: string;
  secretKey: string;
  /** `20130524T000000Z`. Injected so the published vector is reproducible. */
  amzDate: string;
}

/**
 * The headers that authenticate one request, including `Authorization`.
 *
 * Exported for the test that checks it against AWS's published example; nothing else
 * calls it directly.
 */
export function signS3Request(input: SignInput): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers)) {
    headers[name.toLowerCase()] = value.trim();
  }
  headers.host = headers.host ?? input.url.host;
  headers["x-amz-content-sha256"] = input.payloadHash;
  headers["x-amz-date"] = input.amzDate;

  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = names.join(";");

  const canonicalUri = input.url.pathname
    .split("/")
    .map((segment) => encodeRfc3986(decodeURIComponentSafe(segment)))
    .join("/");
  const canonicalQuery = [...input.url.searchParams.entries()]
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)] as const)
    .sort(([leftName, leftValue], [rightName, rightValue]) =>
      leftName === rightName
        ? leftValue.localeCompare(rightValue)
        : leftName.localeCompare(rightName),
    )
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

  const canonicalRequest = [
    input.method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    input.payloadHash,
  ].join("\n");

  const date = input.amzDate.slice(0, 8);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, sha256Hex(canonicalRequest)].join(
    "\n",
  );

  const dateKey = hmac(`AWS4${input.secretKey}`, date);
  const regionKey = hmac(dateKey, input.region);
  const serviceKey = hmac(regionKey, "s3");
  const signingKey = hmac(serviceKey, "aws4_request");
  const signature = new Bun.CryptoHasher("sha256", signingKey).update(stringToSign).digest("hex");

  return {
    ...headers,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function amzDate(date: Date): string {
  return `${date.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
}

export class S3ObjectStore implements ObjectStore {
  private readonly endpoint: URL;
  private readonly prefix: string;
  private readonly multipartThreshold: number;
  private readonly request: typeof fetch;
  private readonly clock: () => Date;

  constructor(private readonly options: S3Options) {
    this.endpoint = new URL(options.endpoint);
    const prefix = (options.prefix ?? "").replace(/^\/+/, "");
    this.prefix = prefix === "" || prefix.endsWith("/") ? prefix : `${prefix}/`;
    this.multipartThreshold = Math.max(
      MIN_PART_SIZE,
      options.multipartThreshold ?? DEFAULT_MULTIPART_THRESHOLD,
    );
    this.request = options.fetch ?? fetch;
    this.clock = options.now ?? (() => new Date());
  }

  private objectKey(key: string): string {
    return this.prefix ? `${this.prefix}${key}` : key;
  }

  private bucketUrl(key?: string): URL {
    const pathStyle = this.options.forcePathStyle ?? true;
    const base = `${this.endpoint.protocol}//${this.endpoint.host}`;
    const encoded = key === undefined ? "" : key.split("/").map(encodeRfc3986).join("/");
    if (pathStyle) {
      return new URL(
        `${base}/${encodeRfc3986(this.options.bucket)}${encoded ? `/${encoded}` : ""}`,
      );
    }
    return new URL(
      `${this.endpoint.protocol}//${this.options.bucket}.${this.endpoint.host}/${encoded}`,
    );
  }

  private signedUrl(key: string | undefined, query: Array<[string, string]>): URL {
    const url = this.bucketUrl(key);
    // Built here rather than through searchParams so the signed order is the sent order.
    const canonical = query
      .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)] as const)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, value]) => `${name}=${value}`)
      .join("&");
    if (canonical) url.search = canonical;
    return url;
  }

  private async send(input: {
    method: string;
    key?: string;
    query?: Array<[string, string]>;
    headers?: Record<string, string>;
    body?: Uint8Array | ReadableStream<Uint8Array> | string | null;
    payloadHash?: string;
    expected?: number[];
  }): Promise<Response> {
    const url = this.signedUrl(input.key, input.query ?? []);
    const payloadHash = input.payloadHash ?? EMPTY_SHA256;
    const signed = signS3Request({
      method: input.method,
      url,
      headers: input.headers ?? {},
      payloadHash,
      region: this.options.region,
      accessKey: this.options.accessKey,
      secretKey: this.options.secretKey,
      amzDate: amzDate(this.clock()),
    });
    // `host` is signed but never sent: fetch derives it from the URL, and it must be the
    // same string for the signature to verify.
    const { host: _host, ...headers } = signed;

    const response = await this.request(url, {
      method: input.method,
      headers,
      ...(input.body !== undefined && input.body !== null ? { body: input.body } : {}),
    });

    const expected = input.expected ?? [200];
    if (!expected.includes(response.status)) {
      const detail = (await response.text().catch(() => "")).slice(0, 500);
      throw new S3Error(
        response.status,
        `S3 ${input.method} ${url.pathname} answered ${response.status}${detail ? `: ${detail}` : ""}`,
      );
    }
    return response;
  }

  async ensure(): Promise<void> {
    try {
      await this.send({ method: "PUT", expected: [200, 204, 409] });
      log.info("object bucket ready", { bucket: this.options.bucket });
    } catch (error) {
      // A bucket an operator created with a narrower policy answers 403 here; that is not
      // a reason to refuse to serve, and the first upload will say so if it is wrong.
      log.warn("could not create the object bucket; assuming it exists", {
        bucket: this.options.bucket,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }
  }

  async put(key: string, body: Uint8Array | Blob, contentType?: string): Promise<void> {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await body.arrayBuffer());
    await this.send({
      method: "PUT",
      key: this.objectKey(key),
      headers: {
        "content-type": contentType ?? "application/octet-stream",
        "content-length": String(bytes.byteLength),
      },
      body: bytes,
      payloadHash: sha256Hex(bytes),
    });
  }

  async putFile(key: string, path: string, contentType?: string): Promise<void> {
    const file = Bun.file(path);
    if (file.size < this.multipartThreshold) {
      const payloadHash = await hashFile(path);
      await this.send({
        method: "PUT",
        key: this.objectKey(key),
        headers: {
          "content-type": contentType ?? "application/octet-stream",
          "content-length": String(file.size),
        },
        body: file.stream(),
        payloadHash,
      });
      return;
    }

    await this.putMultipart(this.objectKey(key), path, contentType);
  }

  /**
   * A file above the single-request comfort zone, in parts.
   *
   * The threshold is the part size too: a part below 5 MiB is refused by S3, and parts
   * this large keep the part count far from the 10,000 ceiling. A failed upload is
   * aborted so the bucket does not keep the parts.
   */
  private async putMultipart(key: string, path: string, contentType?: string): Promise<void> {
    const file = Bun.file(path);
    const partSize = this.multipartThreshold;
    const started = await this.send({
      method: "POST",
      key,
      query: [["uploads", ""]],
      headers: { "content-type": contentType ?? "application/octet-stream" },
      expected: [200],
    });
    const xml = await started.text();
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1];
    if (!uploadId) throw new S3Error(500, "S3 did not return an upload id");

    try {
      const parts: Array<{ number: number; etag: string }> = [];
      for (let offset = 0, number = 1; offset < file.size; offset += partSize, number++) {
        const part = file.slice(offset, Math.min(offset + partSize, file.size));
        const bytes = new Uint8Array(await part.arrayBuffer());
        const uploaded = await this.send({
          method: "PUT",
          key,
          query: [
            ["partNumber", String(number)],
            ["uploadId", uploadId],
          ],
          headers: { "content-length": String(bytes.byteLength) },
          body: bytes,
          payloadHash: sha256Hex(bytes),
        });
        const etag = uploaded.headers.get("etag") ?? "";
        parts.push({ number, etag });
      }

      const body = [
        "<CompleteMultipartUpload>",
        ...parts.map(
          (part) =>
            `<Part><PartNumber>${part.number}</PartNumber><ETag>${escapeXml(part.etag)}</ETag></Part>`,
        ),
        "</CompleteMultipartUpload>",
      ].join("");
      const bytes = new TextEncoder().encode(body);
      await this.send({
        method: "POST",
        key,
        query: [["uploadId", uploadId]],
        headers: {
          "content-type": "application/xml",
          "content-length": String(bytes.byteLength),
        },
        body: bytes,
        payloadHash: sha256Hex(bytes),
      });
    } catch (error) {
      await this.send({
        method: "DELETE",
        key,
        query: [["uploadId", uploadId]],
        expected: [200, 204, 404],
      }).catch(() => {
        // The abort is housekeeping; the upload's own failure is the one to report.
      });
      throw error;
    }
  }

  async get(key: string): Promise<StoredObject | undefined> {
    let response: Response;
    try {
      response = await this.send({
        method: "GET",
        key: this.objectKey(key),
        expected: [200, 206],
      });
    } catch (error) {
      if (error instanceof S3Error && error.status === 404) return undefined;
      throw error;
    }
    const length = Number(response.headers.get("content-length") ?? "");
    return {
      body: response.body as ReadableStream<Uint8Array>,
      ...(Number.isFinite(length) && length >= 0 ? { size: length } : {}),
      ...(response.headers.get("content-type")
        ? { contentType: response.headers.get("content-type") as string }
        : {}),
    };
  }

  async head(key: string): Promise<{ size: number; contentType?: string } | undefined> {
    let response: Response;
    try {
      response = await this.send({ method: "HEAD", key: this.objectKey(key), expected: [200] });
    } catch (error) {
      if (error instanceof S3Error && error.status === 404) return undefined;
      throw error;
    }
    return {
      size: Number(response.headers.get("content-length") ?? 0),
      ...(response.headers.get("content-type")
        ? { contentType: response.headers.get("content-type") as string }
        : {}),
    };
  }

  async delete(key: string): Promise<void> {
    await this.send({
      method: "DELETE",
      key: this.objectKey(key),
      expected: [200, 204, 404],
    });
  }

  /**
   * List and delete, because S3 has no prefix delete. A repository's own keys are a
   * handful of pages at most, and this runs once, after the record is already gone.
   */
  async deletePrefix(prefix: string): Promise<void> {
    const full = this.objectKey(prefix);
    let token: string | undefined;
    for (let page = 0; page < 1000; page++) {
      const query: Array<[string, string]> = [
        ["list-type", "2"],
        ["prefix", full],
        ...(token ? ([["continuation-token", token]] as Array<[string, string]>) : []),
      ];
      const response = await this.send({ method: "GET", query });
      const xml = await response.text();
      const keys = [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((match) =>
        unescapeXml(match[1] as string),
      );
      for (const key of keys) {
        await this.delete(key.startsWith(this.prefix) ? key.slice(this.prefix.length) : key);
      }
      const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1];
      if (!next) break;
      token = unescapeXml(next);
    }
  }
}

async function hashFile(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(path).stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hasher.update(value);
  }
  return hasher.digest("hex");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
