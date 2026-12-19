/**
 * The deployment's hook signing key, turned into something WebCrypto can use.
 *
 * No `node:crypto`: `crypto.subtle` is implemented natively by Bun, and
 * `Bun.CryptoHasher` covers the hashing. That leaves zero packages for the
 * security-critical path.
 */

/**
 * An Ed25519 SubjectPublicKeyInfo is a fixed 44-byte DER structure:
 * a 12-byte prefix, then the 32 raw key bytes. Matching the prefix is what
 * makes "the last 32 bytes" safe to assume — without it, a PEM of another key
 * type would be silently reinterpreted as an Ed25519 key.
 */
const ED25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

const ED25519_RAW_LENGTH = 32;
const ED25519_SPKI_LENGTH = ED25519_SPKI_PREFIX.length + ED25519_RAW_LENGTH;

/**
 * Read the public key from disk, caching it once it can be read.
 *
 * Called per request rather than once at boot, because Enroute generates the
 * key into its data volume on the first run with `--hooks`. In compose that
 * happens around the same time the app starts, so a single boot-time read
 * would race and leave the app permanently without a key.
 */
export function createPublicKeyLoader(path: string): () => Promise<string | undefined> {
  let cached: string | undefined;

  return async () => {
    if (cached !== undefined) return cached;

    const file = Bun.file(path);
    // Not generated yet. Retried on the next call.
    if (!(await file.exists())) return undefined;

    const text = await file.text();
    // Only a complete PEM is remembered. A read that lands while Enroute is still writing
    // the file sees a prefix or nothing at all, and caching that would fail every hook
    // verification until the process restarted — the very race this loader exists for.
    if (text.includes("-----END PUBLIC KEY-----")) cached = text;
    return text;
  };
}

export interface LoadedKey {
  key: CryptoKey;
  /** The RFC 7638 JWK thumbprint Enroute uses as `keyid`. */
  thumbprint: string;
}

const cache = new Map<string, Promise<LoadedKey>>();

/**
 * Import a PEM once and keep the result. Cached by PEM text, so a rotated key
 * simply misses the cache instead of needing invalidation.
 */
export function loadHookKey(pem: string): Promise<LoadedKey> {
  const cached = cache.get(pem);
  if (cached) return cached;

  const pending = importPem(pem).catch((error: unknown) => {
    // Do not cache a failure: the file may be mid-write, and a permanently
    // poisoned cache would turn a moment's glitch into an outage.
    cache.delete(pem);
    throw error;
  });

  cache.set(pem, pending);
  return pending;
}

async function importPem(pem: string): Promise<LoadedKey> {
  const raw = rawFromPem(pem);

  const key = await crypto.subtle.importKey("raw", raw, "Ed25519", true, ["verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", key);

  if (!jwk.x) throw new Error("imported Ed25519 key has no x coordinate");

  // RFC 7638: SHA-256 over the canonical JWK, members in lexicographic order,
  // base64url and unpadded.
  const thumbprint = new Bun.CryptoHasher("sha256")
    .update(`{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`)
    .digest("base64url");

  return { key, thumbprint };
}

function rawFromPem(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");

  let der: Uint8Array;
  try {
    der = Uint8Array.fromBase64(body);
  } catch {
    throw new Error("hook public key is not valid base64");
  }

  if (der.length !== ED25519_SPKI_LENGTH) {
    throw new Error(`hook public key is ${der.length} bytes, expected ${ED25519_SPKI_LENGTH}`);
  }

  for (let i = 0; i < ED25519_SPKI_PREFIX.length; i++) {
    if (der[i] !== ED25519_SPKI_PREFIX[i]) {
      throw new Error("hook public key is not an Ed25519 SPKI key");
    }
  }

  // A copy, not a subarray view: WebCrypto's BufferSource wants an
  // ArrayBuffer-backed view, and `subarray` keeps the original's type.
  return Uint8Array.from(der.subarray(ED25519_SPKI_PREFIX.length));
}
