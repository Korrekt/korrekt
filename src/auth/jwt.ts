/**
 * Minimal JOSE verification for OIDC ID tokens.
 *
 * Only asymmetric algorithms are accepted. `alg` is taken from the message
 * header for algorithm selection but the key type and curve are enforced by
 * the JWKS entry, so a caller cannot downgrade to `none` or HMAC (the classic
 * key-confusion attack).
 */

export type Jwk = Record<string, unknown> & {
  kty?: string;
  kid?: string;
  alg?: string;
  use?: string;
};

export interface JwkSet {
  keys: Jwk[];
}

export interface JwtClaims {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  iat?: unknown;
  nbf?: unknown;
  sub?: unknown;
  nonce?: unknown;
  [key: string]: unknown;
}

export type JwtResult = { ok: true; claims: JwtClaims } | { ok: false; reason: string };

const SUPPORTED_ALGORITHMS = new Set(["RS256", "ES256", "EdDSA"]);

export function b64urlEncode(bytes: Uint8Array): string {
  return bytes.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.fromBase64(
      standard.padEnd(Math.ceil(standard.length / 4) * 4, "="),
    ) as Uint8Array<ArrayBuffer>;
  } catch {
    return undefined;
  }
}

function decodeJson(part: string): unknown {
  const bytes = b64urlDecode(part);
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

type ImportAlgorithm = Parameters<typeof crypto.subtle.importKey>[2];
type VerifyAlgorithm = Parameters<typeof crypto.subtle.verify>[0];

function importParams(alg: string): { algorithm: ImportAlgorithm; verify: VerifyAlgorithm } {
  switch (alg) {
    case "RS256":
      return {
        algorithm: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        verify: { name: "RSASSA-PKCS1-v1_5" },
      };
    case "ES256":
      return {
        algorithm: { name: "ECDSA", namedCurve: "P-256" },
        verify: { name: "ECDSA", hash: "SHA-256" },
      };
    case "EdDSA":
      return { algorithm: { name: "Ed25519" }, verify: { name: "Ed25519" } };
    default:
      throw new Error("unsupported algorithm");
  }
}

export interface VerifyJwtOptions {
  issuer: string;
  audience: string;
  jwks: JwkSet | (() => Promise<JwkSet>);
  now: number;
  nonce?: string;
  /** Allowed clock skew for `iat`/`nbf`, in seconds. */
  skewSeconds?: number;
}

export async function verifyJwt(token: string, options: VerifyJwtOptions): Promise<JwtResult> {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed token" };

  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeJson(headerPart);
  const decoded = decodeJson(payloadPart);
  if (typeof header !== "object" || header === null)
    return { ok: false, reason: "malformed header" };
  if (typeof decoded !== "object" || decoded === null)
    return { ok: false, reason: "malformed payload" };
  const claims = decoded as JwtClaims;

  const alg = (header as { alg?: unknown }).alg;
  if (typeof alg !== "string" || !SUPPORTED_ALGORITHMS.has(alg)) {
    return { ok: false, reason: "unsupported algorithm" };
  }

  const signature = b64urlDecode(signaturePart);
  if (!signature || signature.length === 0) return { ok: false, reason: "malformed signature" };

  let jwks: JwkSet;
  try {
    jwks = typeof options.jwks === "function" ? await options.jwks() : options.jwks;
  } catch {
    return { ok: false, reason: "jwks unavailable" };
  }
  if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
    return { ok: false, reason: "jwks empty" };
  }

  const kid = (header as { kid?: unknown }).kid;
  const candidates = jwks.keys.filter((key) => {
    if (typeof kid === "string" && key.kid !== kid) return false;
    if (typeof key.use === "string" && key.use !== "sig") return false;
    if (typeof key.alg === "string" && key.alg !== alg) return false;
    return true;
  });
  if (candidates.length === 0) return { ok: false, reason: "no matching key" };
  if (candidates.length > 1 && typeof kid !== "string") {
    return { ok: false, reason: "ambiguous key" };
  }

  const key = candidates[0] as Jwk;
  let cryptoKey: CryptoKey;
  try {
    const params = importParams(alg);
    // Bun's `importKey` typings omit the JWK format even though the runtime supports it.
    // The JWK `alg` is dropped before import: it was already checked against the
    // header, and some runtimes reject the JOSE name (`EdDSA`) for Ed25519 keys.
    const { alg: _jwkAlg, ...importable } = key;
    const importJwk = (
      format: "jwk",
      keyData: unknown,
      algorithm: unknown,
      usages: readonly string[],
    ) =>
      crypto.subtle.importKey(
        format as never,
        keyData as never,
        algorithm as never,
        false,
        usages as never,
      );
    cryptoKey = await importJwk("jwk", importable, params.algorithm, ["verify"]);
  } catch {
    return { ok: false, reason: "unusable key" };
  }

  const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
  const params = importParams(alg);
  let valid = false;
  try {
    valid = await crypto.subtle.verify(params.verify, cryptoKey, signature, signed);
  } catch {
    return { ok: false, reason: "signature check failed" };
  }
  if (!valid) return { ok: false, reason: "bad signature" };

  if (claims.iss !== options.issuer) return { ok: false, reason: "wrong issuer" };

  const audience = claims.aud;
  const audiences = Array.isArray(audience) ? audience : [audience];
  if (!audiences.includes(options.audience)) return { ok: false, reason: "wrong audience" };

  if (typeof claims.exp !== "number" || claims.exp <= options.now) {
    return { ok: false, reason: "expired" };
  }

  const skew = options.skewSeconds ?? 60;
  if (typeof claims.nbf === "number" && claims.nbf > options.now + skew) {
    return { ok: false, reason: "not yet valid" };
  }
  if (typeof claims.iat === "number" && claims.iat > options.now + skew) {
    return { ok: false, reason: "issued in the future" };
  }
  if (options.nonce !== undefined && claims.nonce !== options.nonce) {
    return { ok: false, reason: "wrong nonce" };
  }

  return { ok: true, claims };
}

export interface JwksFetcherOptions {
  /** How long a fetched key set is reused, in seconds. */
  ttlSeconds?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * Fetch and cache a JWKS document. A failed refresh falls back to the last
 * good set: key rotation must not turn into a sign-in outage, and a stale key
 * can only verify tokens minted before the rotation.
 */
export function createJwksFetcher(
  url: string,
  options: JwksFetcherOptions = {},
): () => Promise<JwkSet> {
  const ttl = (options.ttlSeconds ?? 300) * 1000;
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let cache: { at: number; set: JwkSet } | undefined;

  return async () => {
    if (cache && now() - cache.at < ttl) return cache.set;

    try {
      const response = await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error(`jwks status ${response.status}`);
      const body = (await response.json()) as { keys?: unknown };
      if (!Array.isArray(body.keys) || body.keys.length === 0) throw new Error("jwks empty");
      const set = { keys: body.keys as Jwk[] };
      cache = { at: now(), set };
      return set;
    } catch (error) {
      if (cache) return cache.set;
      throw error;
    }
  };
}
