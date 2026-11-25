/**
 * OpenSSH signatures (`git -c gpg.format=ssh commit -S`), which is what a modern key does
 * without GnuPG installed (0086).
 *
 * The format is a small binary blob in an armor: a magic, the signer's public key, the
 * namespace, and a signature over the message digest. Nothing here is GnuPG's: an SSH key
 * is a `string keytype` followed by algorithm-specific fields, and the signature covers a
 * framed digest rather than the message, so the bytes hashed here are the bytes the signer
 * hashed.
 */

export type SshSigningKey = {
  /** `ssh-ed25519`, `ssh-rsa` and so on, as the key line names it. */
  type: string;
  /** The base64 blob from the key line, which is what a stored key records. */
  blob: string;
  /** Free text after the blob: a comment, usually `person@host`. */
  comment: string;
  /** A stable identifier: the key's wire encoding, base64. */
  fingerprint: string;
  ed25519?: Uint8Array;
  rsa?: { modulus: Uint8Array; exponent: Uint8Array };
};

export class SshSignatureError extends Error {}

type Cursor = { bytes: Uint8Array; at: number };

function take(cursor: Cursor, length: number): Uint8Array {
  if (cursor.at + length > cursor.bytes.length) {
    throw new SshSignatureError("the blob runs past its end");
  }
  const slice = cursor.bytes.subarray(cursor.at, cursor.at + length);
  cursor.at += length;
  return slice;
}

function uint32(cursor: Cursor): number {
  const bytes = take(cursor, 4);
  return (
    ((bytes[0] as number) << 24) |
    ((bytes[1] as number) << 16) |
    ((bytes[2] as number) << 8) |
    (bytes[3] as number)
  );
}

function string(cursor: Cursor): Uint8Array {
  return take(cursor, uint32(cursor));
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** A key line: `ssh-ed25519 AAAA... comment`, or the bare base64 an API accepts. */
export function parseSshPublicKey(line: string): SshSigningKey {
  const parts = line.trim().split(/\s+/);
  const [type, encoded, ...rest] = parts;
  if (!type || !encoded) throw new SshSignatureError("the key line names no key");
  const bytes = Uint8Array.fromBase64(encoded);
  const cursor: Cursor = { bytes, at: 0 };
  const declared = text(string(cursor));
  if (declared !== type) throw new SshSignatureError("the key line disagrees with its blob");

  const key: SshSigningKey = {
    type,
    blob: encoded,
    comment: rest.join(" "),
    fingerprint: encoded,
  };
  if (type === "ssh-ed25519") {
    const point = string(cursor);
    if (point.length !== 32) throw new SshSignatureError("an Ed25519 point is 32 bytes");
    key.ed25519 = new Uint8Array(point);
    return key;
  }
  if (type === "ssh-rsa") {
    key.rsa = { exponent: new Uint8Array(string(cursor)), modulus: new Uint8Array(string(cursor)) };
    return key;
  }
  throw new SshSignatureError(`${type} keys are not read`);
}

/** The base64 between the armor headers and its end line. */
function dearmor(armored: string): Uint8Array {
  const body = armored
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("-----"));
  if (body.length === 0) throw new SshSignatureError("the armored block has no data");
  return Uint8Array.fromBase64(body.join(""));
}

/** The bytes an SSH signature covers: the magic, the namespace, and the message digest. */
export function sshSignedPayload(
  namespace: string,
  hashAlgorithm: string,
  message: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  // SSH names its hashes `sha256`/`sha512`; WebCrypto spells them with a dash and caps.
  const digest = crypto.subtle.digest(
    hashAlgorithm === "sha512" ? "SHA-512" : "SHA-256",
    Uint8Array.from(message),
  );
  return digest.then((hashed) => {
    // The preamble is six raw bytes; everything after it is a length-prefixed string.
    const parts = [
      new TextEncoder().encode("SSHSIG"),
      str(namespace),
      str(""),
      str(hashAlgorithm),
      str(new Uint8Array(hashed)),
    ];
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  });
}

function str(value: string | Uint8Array): Uint8Array<ArrayBuffer> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const out = new Uint8Array(4 + bytes.length);
  out[0] = (bytes.length >>> 24) & 0xff;
  out[1] = (bytes.length >>> 16) & 0xff;
  out[2] = (bytes.length >>> 8) & 0xff;
  out[3] = bytes.length & 0xff;
  out.set(bytes, 4);
  return out;
}

export type SshVerdict =
  | { valid: true; fingerprint: string }
  | { valid: false; reason: "unreadable" | "unsupported" | "no_key" | "bad_signature" };

/**
 * Verify an armored SSH signature over `message` against the keys a person uploaded.
 *
 * The signer's own public key travels inside the signature, which makes the uploaded key
 * the authority rather than the blob: the blob only says *which* key to look for, and a
 * signature is valid here only when its blob names a key someone registered.
 */
export async function verifySshSignature(input: {
  signature: string;
  message: Uint8Array;
  keys: SshSigningKey[];
  namespace?: string;
}): Promise<SshVerdict> {
  const namespace = input.namespace ?? "git";
  let signerBlob: string;
  let signatureType: string;
  let signatureBlob: Uint8Array;
  let hashAlgorithm: string;
  try {
    const cursor: Cursor = { bytes: dearmor(input.signature), at: 0 };
    if (text(take(cursor, 6)) !== "SSHSIG") return { valid: false, reason: "unreadable" };
    if (uint32(cursor) !== 1) return { valid: false, reason: "unsupported" };
    const publicKey = string(cursor);
    const signedNamespace = text(string(cursor));
    string(cursor); // reserved
    hashAlgorithm = text(string(cursor));
    const inner: Cursor = { bytes: string(cursor), at: 0 };
    signatureType = text(string(inner));
    signatureBlob = new Uint8Array(string(inner));
    signerBlob = new Uint8Array(publicKey).toBase64();
    if (signedNamespace !== namespace) return { valid: false, reason: "unsupported" };
  } catch {
    return { valid: false, reason: "unreadable" };
  }
  if (hashAlgorithm !== "sha256" && hashAlgorithm !== "sha512") {
    return { valid: false, reason: "unsupported" };
  }

  const key = input.keys.find((candidate) => candidate.blob === signerBlob);
  if (!key) return { valid: false, reason: "no_key" };

  const signed = await sshSignedPayload(namespace, hashAlgorithm, input.message);
  let ok = false;
  try {
    if (signatureType === "ssh-ed25519" && key.ed25519 && signatureBlob.length === 64) {
      const imported = await crypto.subtle.importKey(
        "raw",
        Uint8Array.from(key.ed25519),
        { name: "Ed25519" },
        false,
        ["verify"],
      );
      ok = await crypto.subtle.verify(
        { name: "Ed25519" },
        imported,
        Uint8Array.from(signatureBlob),
        signed,
      );
    } else if ((signatureType === "rsa-sha2-256" || signatureType === "rsa-sha2-512") && key.rsa) {
      const hash = signatureType === "rsa-sha2-256" ? "SHA-256" : "SHA-512";
      const imported = await crypto.subtle.importKey(
        "jwk",
        {
          kty: "RSA",
          n: Uint8Array.from(key.rsa.modulus).toBase64({
            alphabet: "base64url",
            omitPadding: true,
          }),
          e: Uint8Array.from(key.rsa.exponent).toBase64({
            alphabet: "base64url",
            omitPadding: true,
          }),
        },
        { name: "RSASSA-PKCS1-v1_5", hash },
        false,
        ["verify"],
      );
      ok = await crypto.subtle.verify(
        { name: "RSASSA-PKCS1-v1_5" },
        imported,
        Uint8Array.from(signatureBlob),
        signed,
      );
    } else {
      return { valid: false, reason: "unsupported" };
    }
  } catch {
    ok = false;
  }
  return ok
    ? { valid: true, fingerprint: key.fingerprint }
    : { valid: false, reason: "bad_signature" };
}
