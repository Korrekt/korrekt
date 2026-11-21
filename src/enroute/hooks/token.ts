/**
 * Stateless access tokens (D4).
 *
 * The same token is the Git password and the `gh` token, so it must outlive an
 * OIDC ID token by weeks. It is therefore self-describing and signed rather
 * than looked up: nothing is stored, and checking one costs a single HMAC.
 *
 * Format: `k1.<base64url payload>.<base64url HMAC-SHA256 over "k1.<payload>">`
 *
 * The weak point is revocation, by construction: rotating the secret revokes
 * every token at once. A revocation list is the upgrade path; short lifetimes
 * are the mitigation until then.
 */

/**
 * A pipeline worker's credential (D43): exactly one repository, and nothing else.
 *
 * It is an object rather than a bare repository key so that a later scoping field can be
 * added without the old string form silently acquiring a new meaning. An unknown key is
 * refused rather than ignored, because a field this version does not understand must not
 * be read as permission.
 */
export interface RunnerClaim {
  /** The one repository this credential belongs to, `owner/name`. */
  repo: string;
}

export interface TokenClaims {
  /** Stable subject from the IdP. Becomes `Granted.actor`. */
  sub: string;
  /** Display handle. */
  login: string;
  /** Display name, when the IdP or the minter provided one. */
  name?: string;
  /** Address used for commit authorship. Never an identity by itself. */
  email?: string;
  /** Group claims, e.g. `korrekt:acme:write`. */
  groups: string[];
  /** Expiry, in Unix seconds. */
  exp: number;
  /** Issued at, in Unix seconds. Optional for tokens minted before D24. */
  iat?: number;
  /** Revocation handle. Optional for tokens minted before D24. */
  jti?: string;
  /**
   * Present only on a runner credential (D43). It narrows the token to one repository
   * and forbids every write; a token without it is unaffected.
   */
  runner?: RunnerClaim;
}

export interface VerifyOptions {
  /** Called only when the token carries a `jti`. */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
}

export type TokenResult =
  | { ok: true; claims: TokenClaims }
  | { ok: false; reason: string };

const VERSION = "k1";

/** Cheap upper bound before any parsing happens. */
const MAX_TOKEN_LENGTH = 4096;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function b64urlEncode(bytes: Uint8Array): string {
  return bytes.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(value: string): Uint8Array | undefined {
  try {
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
    return Uint8Array.fromBase64(padded);
  } catch {
    return undefined;
  }
}

function sign(secret: string, payloadPart: string): Uint8Array {
  return new Bun.CryptoHasher("sha256", secret)
    .update(`${VERSION}.${payloadPart}`)
    .digest();
}

/**
 * Compare without an early exit, so a guess cannot be refined by timing.
 * Length is not secret, so comparing it first leaks nothing.
 */
function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;

  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }

  return difference === 0;
}

export function mintToken(claims: TokenClaims, secret: string): string {
  const payloadPart = b64urlEncode(encoder.encode(JSON.stringify(claims)));
  return `${VERSION}.${payloadPart}.${b64urlEncode(sign(secret, payloadPart))}`;
}

export async function verifyToken(
  token: string,
  secret: string,
  now: number,
  options: VerifyOptions = {},
): Promise<TokenResult> {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "malformed token" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed token" };

  const [version, payloadPart, signaturePart] = parts as [string, string, string];
  if (version !== VERSION) return { ok: false, reason: "unsupported token version" };

  const provided = b64urlDecode(signaturePart);
  if (!provided) return { ok: false, reason: "malformed signature" };

  // Signature first: nothing in the payload is trusted until this passes.
  if (!constantTimeEqual(provided, sign(secret, payloadPart))) {
    return { ok: false, reason: "signature mismatch" };
  }

  const payload = b64urlDecode(payloadPart);
  if (!payload) return { ok: false, reason: "malformed payload" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(payload));
  } catch {
    return { ok: false, reason: "malformed payload" };
  }

  if (!isClaims(parsed)) return { ok: false, reason: "malformed claims" };
  if (parsed.exp <= now) return { ok: false, reason: "token expired" };

  if (parsed.jti && (await options.isRevoked?.(parsed.jti))) {
    return { ok: false, reason: "token revoked" };
  }

  return { ok: true, claims: parsed };
}

function isClaims(value: unknown): value is TokenClaims {
  if (typeof value !== "object" || value === null) return false;

  const claims = value as Record<string, unknown>;

  return (
    typeof claims.sub === "string" &&
    claims.sub !== "" &&
    typeof claims.login === "string" &&
    (claims.name === undefined || typeof claims.name === "string") &&
    (claims.email === undefined || typeof claims.email === "string") &&
    Array.isArray(claims.groups) &&
    claims.groups.every((group) => typeof group === "string") &&
    typeof claims.exp === "number" &&
    Number.isFinite(claims.exp) &&
    (claims.iat === undefined ||
      (typeof claims.iat === "number" && Number.isFinite(claims.iat))) &&
    (claims.jti === undefined || typeof claims.jti === "string") &&
    (claims.runner === undefined ||
      (isRunnerClaim(claims.runner) && claims.groups.length === 0))
  );
}

/**
 * One repository key, and only the fields we know.
 *
 * A claim we cannot read makes the whole token invalid rather than being ignored: falling
 * back to "no runner claim" would hand a worker's credential the group access D43 exists
 * to take away, and falling back to "any repository" is worse still.
 */
export function isRunnerClaim(value: unknown): value is RunnerClaim {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const claim = value as Record<string, unknown>;
  if (Object.keys(claim).length !== 1) return false;
  if (typeof claim.repo !== "string") return false;

  const parts = claim.repo.split("/");
  if (parts.length !== 2) return false;

  return parts.every((part) => /^[A-Za-z0-9._-]+$/.test(part) && part !== "." && part !== "..");
}
