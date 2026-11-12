import {
  createHash,
  createPublicKey,
  verify as verifyEd25519,
  type KeyObject,
} from "node:crypto";

/**
 * RFC 9421 HTTP Message Signature verification for Enroute hooks.
 *
 * Written by hand rather than with an RFC 9421 library, following Enroute's own
 * guidance (`.reference/enroute/skills/build-on-enroute/references/signature.md`):
 * every library in this space is pre-1.0 or draft-era, and three of the seven
 * steps stay ours regardless, each of them a way to pass every test while
 * verifying nothing.
 *
 * Those three are why this file exists instead of a dependency:
 *
 * 1. The component list. A library verifies whatever list the caller names, so
 *    a caller can drop `content-digest` and sign nothing about the body. We
 *    refuse every list but the expected one.
 * 2. The digest. The signature covers the Content-Digest *header*, never the
 *    bytes, so something still has to hash the raw body and compare.
 * 3. The authority and path. A library reads these off the request, which is
 *    the Host and path a proxy just rewrote. Ours come from configuration.
 */

/** The only component list we accept, verbatim as Enroute emits it. */
const REQUIRED_COMPONENTS = [
  "@method",
  "@authority",
  "@path",
  "content-digest",
] as const;

const MAX_SKEW_SECONDS = 300;

export type VerifyResult =
  | { ok: true; keyid: string }
  | { ok: false; reason: string };

export interface VerifyInput {
  /** The configured `hooks.endpoint_url` — never the arriving URL. */
  endpointUrl: string;
  /** The raw request headers as they arrived. Header names are case-insensitive. */
  headers: Headers;
  /** The raw body bytes, before any parsing. */
  body: Uint8Array;
  /** SPKI PEM of the deployment's public signing key. */
  publicKeyPem: string;
  /**
   * Current time in Unix seconds. Injected so the skew check is testable
   * against the published vector instead of only against the wall clock.
   */
  now: number;
}

const fail = (reason: string): VerifyResult => ({ ok: false, reason });

/**
 * The RFC 7638 JWK thumbprint Enroute uses as `keyid`: base64url, unpadded,
 * SHA-256 over the canonical JWK with its members in lexicographic order.
 */
export function keyThumbprint(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: "jwk" }) as {
    kty?: string;
    crv?: string;
    x?: string;
  };

  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.x) {
    throw new Error(`expected an Ed25519 public key, got ${jwk.kty}/${jwk.crv}`);
  }

  return createHash("sha256")
    .update(`{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`)
    .digest("base64url");
}

/**
 * Split `Signature-Input` into its label and its parameters.
 *
 * Enroute sends exactly one entry. More than one is refused rather than
 * guessed at: refusing a valid multi-signature request is a false negative on
 * a deployment we operate ourselves, while picking the wrong entry is a way to
 * verify the wrong thing.
 */
function parseSignatureInput(value: string): { label: string; params: string } | string {
  const entries = value.split(",").filter((part) => part.trim() !== "");
  if (entries.length !== 1) {
    return `expected one signature entry, got ${entries.length}`;
  }

  const entry = (entries[0] ?? "").trim();
  const eq = entry.indexOf("=");
  if (eq < 1) return "malformed signature-input";

  const label = entry.slice(0, eq).trim();
  // Verbatim: this exact string is copied into the signature base.
  const params = entry.slice(eq + 1);

  return { label, params };
}

/** The quoted component names in an inner list, in order. */
function componentsOf(params: string): string[] | string {
  const open = params.indexOf("(");
  const close = params.indexOf(")");
  if (open === -1 || close === -1 || close < open) return "malformed component list";

  const inner = params.slice(open + 1, close);
  const names = [...inner.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");

  if (names.length === 0) return "empty component list";
  return names;
}

function paramValue(params: string, name: string): string | undefined {
  const match = new RegExp(`;\\s*${name}="?([^";]*)"?`).exec(params);
  return match?.[1];
}

/**
 * Verify a hook call. Refuses at the first failing step, in the order Enroute
 * documents, and never throws.
 */
export function verifyHookSignature(input: VerifyInput): VerifyResult {
  const { headers, body, now, publicKeyPem } = input;

  // 1. Signature-Input
  const signatureInput = headers.get("signature-input");
  if (!signatureInput) return fail("missing signature-input");

  const parsed = parseSignatureInput(signatureInput);
  if (typeof parsed === "string") return fail(parsed);
  const { label, params } = parsed;

  // 2. The component list must be exactly what we expect.
  const components = componentsOf(params);
  if (typeof components === "string") return fail(components);
  if (
    components.length !== REQUIRED_COMPONENTS.length ||
    components.some((name, i) => name !== REQUIRED_COMPONENTS[i])
  ) {
    return fail(`unexpected covered components: ${components.join(" ")}`);
  }

  // 3. created, in both directions.
  const createdRaw = paramValue(params, "created");
  if (!createdRaw) return fail("missing created parameter");
  const created = Number(createdRaw);
  if (!Number.isFinite(created)) return fail("malformed created parameter");
  if (Math.abs(now - created) > MAX_SKEW_SECONDS) {
    return fail(`created ${created} is outside ${MAX_SKEW_SECONDS}s of now ${now}`);
  }

  // 4. Select the key by keyid. The algorithm comes from the key, never from
  //    the message, so any `alg` parameter is ignored on purpose.
  const keyid = paramValue(params, "keyid");
  if (!keyid) return fail("missing keyid parameter");

  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    return fail("configured public key is not a valid PEM");
  }

  let expectedKeyid: string;
  try {
    expectedKeyid = keyThumbprint(publicKey);
  } catch {
    return fail("configured public key is not Ed25519");
  }

  if (keyid !== expectedKeyid) {
    return fail(`unknown keyid ${keyid}`);
  }

  // 5. The digest covers the *header*; this is the only check that covers the
  //    bytes that actually arrived.
  const digest = headers.get("content-digest");
  if (!digest) return fail("missing content-digest");

  const expectedDigest = `sha-256=:${createHash("sha256").update(body).digest("base64")}:`;
  if (digest !== expectedDigest) {
    return fail("content-digest does not match the body");
  }

  // 6. Build the signature base. Authority and path come from configuration.
  let url: URL;
  try {
    url = new URL(input.endpointUrl);
  } catch {
    return fail("configured endpoint URL is not a URL");
  }

  const signatureBase = [
    `"@method": POST`,
    // `host` carries a port only when the configured URL names one.
    `"@authority": ${url.host}`,
    `"@path": ${url.pathname}`,
    `"content-digest": ${digest}`,
    // Everything after the label, copied through unchanged.
    `"@signature-params": ${params}`,
  ].join("\n");

  // 7. Verify.
  const signatureHeader = headers.get("signature");
  if (!signatureHeader) return fail("missing signature");

  const signatureBytes = extractSignatureValue(signatureHeader, label);
  if (typeof signatureBytes === "string") return fail(signatureBytes);

  try {
    const ok = verifyEd25519(
      null,
      Buffer.from(signatureBase, "utf8"),
      publicKey,
      signatureBytes,
    );
    return ok ? { ok: true, keyid } : fail("signature does not verify");
  } catch {
    return fail("signature could not be verified");
  }
}

/**
 * Pull the raw signature bytes for `label` out of a `Signature` header.
 * The value is a byte sequence delimited by colons: `sig1=:<base64>:`.
 */
function extractSignatureValue(header: string, label: string): Buffer | string {
  const prefix = `${label}=:`;
  const start = header.indexOf(prefix);
  if (start === -1) return `signature has no entry for ${label}`;

  const bodyStart = start + prefix.length;
  const end = header.indexOf(":", bodyStart);
  if (end === -1) return "malformed signature value";

  return Buffer.from(header.slice(bodyStart, end), "base64");
}
