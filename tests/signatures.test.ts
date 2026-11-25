import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { splitCommitObject, verifyCommitSignature } from "../src/lib/commit-signature";
import { parseOpenPgpPublicKeys, verifyOpenPgpSignature } from "../src/lib/openpgp";
import { parseSshPublicKey, verifySshSignature } from "../src/lib/sshsig";

/**
 * Real signatures, made by the tools that make them.
 *
 * Every vector here was produced on disk — `gpg --quick-gen-key` plus `git commit -S`, and
 * `ssh-keygen` plus `git -c gpg.format=ssh commit -S` — and committed as an object and its
 * public key. Verifying our own output would prove only that the two agree, which is the
 * mistake `tests/signature.test.ts` exists to avoid on the hook path.
 */

const at = (name: string) => join(import.meta.dir, "fixtures", "signatures", name);
const read = (name: string) => readFileSync(at(name), "utf8");

const RSA_COMMIT = read("rsa-gpg.commit");
const RSA_KEY = read("rsa-gpg.pub.asc");
const ED_COMMIT = read("ed25519-gpg.commit");
const ED_KEY = read("ed25519-gpg.pub.asc");
const SSH_COMMIT = read("ed25519-ssh.commit");
const SSH_KEY = read("ed25519-ssh.pub");
const SSH_RSA_COMMIT = read("rsa-ssh.commit");
const SSH_RSA_KEY = read("rsa-ssh.pub");

describe("an OpenPGP signature over a commit (0086)", () => {
  test("an RSA-signed commit verifies against its key", async () => {
    const keys = await parseOpenPgpPublicKeys(RSA_KEY);
    const { payload, signature } = splitCommitObject(RSA_COMMIT);
    expect(signature).toContain("BEGIN PGP SIGNATURE");
    // The payload is the object without the signature header, which is what git signed.
    expect(payload.startsWith("tree ")).toBe(true);
    expect(payload).not.toContain("gpgsig");

    const verdict = await verifyOpenPgpSignature({
      signature: signature!,
      payload: new TextEncoder().encode(payload),
      keys,
    });
    expect(verdict).toEqual({ valid: true, keyId: keys[0]!.keyId });
  });

  test("an Ed25519-signed commit verifies against its key", async () => {
    const keys = await parseOpenPgpPublicKeys(ED_KEY);
    const { payload, signature } = splitCommitObject(ED_COMMIT);
    const verdict = await verifyOpenPgpSignature({
      signature: signature!,
      payload: new TextEncoder().encode(payload),
      keys,
    });
    expect(verdict.valid).toBe(true);
  });

  test("a changed byte in the payload is a bad signature, not a pass", async () => {
    const keys = await parseOpenPgpPublicKeys(RSA_KEY);
    const { payload, signature } = splitCommitObject(RSA_COMMIT);
    const tampered = payload.replace("RSA signed commit", "RSA signed commit!");
    const verdict = await verifyOpenPgpSignature({
      signature: signature!,
      payload: new TextEncoder().encode(tampered),
      keys,
    });
    expect(verdict).toEqual({ valid: false, reason: "bad_signature" });
  });

  test("a signature naming a key nobody registered is reported as such", async () => {
    const { payload, signature } = splitCommitObject(RSA_COMMIT);
    const otherKeys = await parseOpenPgpPublicKeys(ED_KEY);
    const verdict = await verifyOpenPgpSignature({
      signature: signature!,
      payload: new TextEncoder().encode(payload),
      keys: otherKeys,
    });
    expect(verdict).toEqual({ valid: false, reason: "no_key" });
  });

  test("a key id is the fingerprint's tail, so a signature can name it", async () => {
    const keys = await parseOpenPgpPublicKeys(RSA_KEY);
    expect(keys[0]!.fingerprint).toHaveLength(40);
    expect(keys[0]!.keyId).toBe(keys[0]!.fingerprint.slice(-16));
    expect(keys[0]!.userIds[0]).toContain("signer@example.com");
  });
});

describe("an SSH signature over a commit (0086)", () => {
  test("an Ed25519 SSH signature verifies against its key", async () => {
    const key = parseSshPublicKey(SSH_KEY);
    const { payload, signature } = splitCommitObject(SSH_COMMIT);
    expect(signature).toContain("BEGIN SSH SIGNATURE");
    const verdict = await verifySshSignature({
      signature: signature!,
      message: new TextEncoder().encode(payload),
      keys: [key],
    });
    expect(verdict).toEqual({ valid: true, fingerprint: key.fingerprint });
  });

  test("an RSA SSH signature verifies, under rsa-sha2-512", async () => {
    const key = parseSshPublicKey(SSH_RSA_KEY);
    const { payload, signature } = splitCommitObject(SSH_RSA_COMMIT);
    const verdict = await verifySshSignature({
      signature: signature!,
      message: new TextEncoder().encode(payload),
      keys: [key],
    });
    expect(verdict.valid).toBe(true);
  });

  test("the signer's blob has to match a registered key, not merely carry a signature", async () => {
    const { payload, signature } = splitCommitObject(SSH_COMMIT);
    // A key the person registered, but not the one that signed.
    const other = parseSshPublicKey(SSH_RSA_KEY);
    const verdict = await verifySshSignature({
      signature: signature!,
      message: new TextEncoder().encode(payload),
      keys: [other],
    });
    expect(verdict).toEqual({ valid: false, reason: "no_key" });
  });

  test("a changed message is a bad signature", async () => {
    const key = parseSshPublicKey(SSH_KEY);
    const { payload, signature } = splitCommitObject(SSH_COMMIT);
    const tampered = payload.replace("SSH signed commit", "SSH signed commit!");
    const verdict = await verifySshSignature({
      signature: signature!,
      message: new TextEncoder().encode(tampered),
      keys: [key],
    });
    expect(verdict).toEqual({ valid: false, reason: "bad_signature" });
  });
});

describe("a commit's verdict (0086)", () => {
  test("an unsigned commit says so, with no payload to verify", async () => {
    const verdict = await verifyCommitSignature({
      object:
        "tree abc\nauthor A <a@example.com> 1 +0000\ncommitter A <a@example.com> 1 +0000\n\nmessage\n",
      gpgKeys: [],
      sshKeys: [],
    });
    expect(verdict).toEqual({ verified: false, reason: "unsigned" });
  });

  test("both formats are recognised from the armor under one header", async () => {
    const gpg = await parseOpenPgpPublicKeys(RSA_KEY);
    const ssh = [parseSshPublicKey(SSH_KEY)];
    expect(
      (await verifyCommitSignature({ object: RSA_COMMIT, gpgKeys: gpg, sshKeys: [] })).verified,
    ).toBe(true);
    expect(
      (await verifyCommitSignature({ object: SSH_COMMIT, gpgKeys: [], sshKeys: ssh })).verified,
    ).toBe(true);
    // A key of the wrong family does not verify the other format.
    expect(
      (await verifyCommitSignature({ object: SSH_COMMIT, gpgKeys: gpg, sshKeys: [] })).reason,
    ).toBe("unknown_key");
  });

  test("the verdict carries the armor and the signed payload, as the API reports them", async () => {
    const gpg = await parseOpenPgpPublicKeys(RSA_KEY);
    const verdict = await verifyCommitSignature({ object: RSA_COMMIT, gpgKeys: gpg, sshKeys: [] });
    expect(verdict.signature).toContain("BEGIN PGP SIGNATURE");
    expect(verdict.payload).toContain("RSA signed commit");
    expect(verdict.keyId).toBe(gpg[0]!.keyId);
  });
});
