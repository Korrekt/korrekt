/**
 * gRPC statuses, mapped to something callers can act on.
 *
 * Enroute puts the status in trailers for an ordinary answer and in the
 * response headers for a trailers-only answer (a call that failed before it
 * produced anything). The client normalises both into this error.
 */

export const GRPC_STATUS_NAMES: Record<number, string> = {
  0: "OK",
  1: "CANCELLED",
  2: "UNKNOWN",
  3: "INVALID_ARGUMENT",
  4: "DEADLINE_EXCEEDED",
  5: "NOT_FOUND",
  6: "ALREADY_EXISTS",
  7: "PERMISSION_DENIED",
  8: "RESOURCE_EXHAUSTED",
  9: "FAILED_PRECONDITION",
  10: "ABORTED",
  11: "OUT_OF_RANGE",
  12: "UNIMPLEMENTED",
  13: "INTERNAL",
  14: "UNAVAILABLE",
  15: "DATA_LOSS",
  16: "UNAUTHENTICATED",
};

export class EnrouteError extends Error {
  readonly code: number;
  readonly codeName: string;
  /** Only UNAVAILABLE is safe to retry blindly; a write is never retried. */
  readonly retryable: boolean;

  constructor(code: number, message: string) {
    const codeName = GRPC_STATUS_NAMES[code] ?? `GRPC_${code}`;
    super(`${codeName}: ${message}`);
    this.name = "EnrouteError";
    this.code = code;
    this.codeName = codeName;
    this.retryable = code === 14;
  }
}

/** `grpc-message` is percent-encoded UTF-8. */
export function decodeGrpcMessage(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
