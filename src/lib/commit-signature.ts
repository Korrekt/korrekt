/**
 * A commit object's signature, and whether it verifies (0086).
 *
 * git writes the signature as a `gpgsig` header inside the object and signs the object
 * without that header, so the payload is the object as it arrived minus those lines. Both
 * an OpenPGP armor and an OpenSSH one travel under `gpgsig`; the armor says which.
 *
 * A verdict names the key that verified it, because "verified" with no key is a claim about
 * a person that nothing supports.
 */

import { type OpenPgpKey, verifyOpenPgpSignature } from "./openpgp";
import { type SshSigningKey, verifySshSignature } from "./sshsig";

export type SignatureReason =
  | "unsigned"
  | "unreadable"
  | "unsupported"
  | "unknown_key"
  | "bad_signature"
  /** The commit object could not be read, so nothing about it is known (never a pass). */
  | "unavailable";

export type CommitSignatureVerdict = {
  verified: boolean;
  reason?: SignatureReason;
  /** The armored signature as it arrived, for the API's `verification.signature`. */
  signature?: string;
  /** The payload git signed: the commit object without its signature header. */
  payload?: string;
  /** Which key verified it: an OpenPGP key id or an SSH key fingerprint. */
  keyId?: string;
  /** Which login owns that key, once the caller has resolved it. */
  login?: string;
};

/**
 * Split a commit object into the payload that was signed and the armor that signs it.
 *
 * A signature continues on the following lines, each prefixed with one space, which is
 * git's own line folding; unfoldeing here keeps the armor byte-identical to what was signed.
 */
export function splitCommitObject(object: string): { payload: string; signature?: string } {
  const end = object.indexOf("\n\n");
  const head = end === -1 ? object : object.slice(0, end);
  const rest = end === -1 ? "" : object.slice(end);
  const lines = head.split("\n");
  const kept: string[] = [];
  let signature: string | undefined;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] as string;
    if (!line.startsWith("gpgsig ") && line !== "gpgsig") {
      kept.push(line);
      continue;
    }
    const value = [line.slice("gpgsig ".length)];
    while (at + 1 < lines.length && (lines[at + 1] as string).startsWith(" ")) {
      at += 1;
      value.push((lines[at] as string).slice(1));
    }
    // `gpgsig-sha256` is a second signature for a SHA-256 repository; the object is signed
    // twice over different digests, and a repository here is SHA-1, so the SHA-1 one is the
    // one a client reads.
    signature ??= value.join("\n");
  }
  return { payload: `${kept.join("\n")}${rest}`, ...(signature ? { signature } : {}) };
}

/** Which of the two formats an armor is, by its header line. */
function armorFormat(armor: string): "openpgp" | "ssh" | undefined {
  if (armor.includes("BEGIN PGP SIGNATURE")) return "openpgp";
  if (armor.includes("BEGIN SSH SIGNATURE")) return "ssh";
  return undefined;
}

/**
 * Verify a commit object against a person's registered keys.
 *
 * Keys are tried in the order they were registered, and the first match wins: a commit
 * signed twice over (rare, but a rebase can leave a second signature) is still one verdict.
 */
export async function verifyCommitSignature(input: {
  object: string;
  gpgKeys: OpenPgpKey[];
  sshKeys: SshSigningKey[];
}): Promise<CommitSignatureVerdict> {
  const { payload, signature } = splitCommitObject(input.object);
  if (!signature) return { verified: false, reason: "unsigned" };

  const format = armorFormat(signature);
  const payloadBytes = new TextEncoder().encode(payload);
  if (format === "openpgp") {
    const verdict = await verifyOpenPgpSignature({
      signature,
      payload: payloadBytes,
      keys: input.gpgKeys,
    });
    if (!verdict.valid) {
      return {
        verified: false,
        reason: verdict.reason === "no_key" ? "unknown_key" : verdict.reason,
        signature,
        payload,
      };
    }
    return { verified: true, signature, payload, keyId: verdict.keyId };
  }
  if (format === "ssh") {
    const verdict = await verifySshSignature({
      signature,
      message: payloadBytes,
      keys: input.sshKeys,
      namespace: "git",
    });
    if (!verdict.valid) {
      return {
        verified: false,
        reason: verdict.reason === "no_key" ? "unknown_key" : verdict.reason,
        signature,
        payload,
      };
    }
    return { verified: true, signature, payload, keyId: verdict.fingerprint };
  }
  return { verified: false, reason: "unreadable", signature, payload };
}
