import { type CommitSignatureVerdict, verifyCommitSignature } from "../../../lib/commit-signature";
import { OpenPgpError, type OpenPgpKey, parseOpenPgpPublicKeys } from "../../../lib/openpgp";
import { type SshSigningKey, SshSignatureError, parseSshPublicKey } from "../../../lib/sshsig";
import type { GpgKeyRecord, SshSigningKeyRecord } from "../../../store/types";
import { nodeId, numericId, type ApiDeps } from "../helpers";

/** One key, parsed and tied to the account that registered it. */
export type ParsedKey = { login: string; gpg?: OpenPgpKey; ssh?: SshSigningKey };

/**
 * Every signing key on the instance, parsed once.
 *
 * Parsing is what costs; verification is a hash and a signature check. A listing route
 * verifies a page of commits, so the key set is read and parsed once per request rather
 * than once per commit.
 */
export async function loadSigningKeys(deps: ApiDeps): Promise<ParsedKey[]> {
  const parsed: ParsedKey[] = [];
  for (const record of await deps.store.gpgKeys.list()) {
    try {
      for (const key of await parseOpenPgpPublicKeys(record.armored)) {
        parsed.push({ login: record.login, gpg: key });
      }
    } catch (error) {
      // A key that does not parse contributes nothing. It is not an error a reader should
      // see: the commit simply stays unverified.
      if (!(error instanceof OpenPgpError)) throw error;
    }
  }
  for (const record of await deps.store.sshSigningKeys.list()) {
    try {
      parsed.push({ login: record.login, ssh: parseSshPublicKey(record.key) });
    } catch (error) {
      if (!(error instanceof SshSignatureError)) throw error;
    }
  }
  return parsed;
}

/**
 * Verify one commit object.
 *
 * The object is read from Enroute because git keeps the signature inside it — the commit
 * listing carries none — and the read is what makes the answer a fact rather than a guess.
 */
export async function verifyCommit(
  deps: ApiDeps,
  key: string,
  sha: string,
  keys?: ParsedKey[],
): Promise<CommitSignatureVerdict> {
  const parsed = keys ?? (await loadSigningKeys(deps));
  const object = await deps.enroute.getObject(key, sha);
  if (object.header.kind !== "commit") return { verified: false, reason: "unreadable" };

  const verdict = await verifyCommitSignature({
    object: new TextDecoder().decode(object.data),
    gpgKeys: parsed.flatMap((entry) => (entry.gpg ? [entry.gpg] : [])),
    sshKeys: parsed.flatMap((entry) => (entry.ssh ? [entry.ssh] : [])),
  });
  const owner = verdict.keyId
    ? parsed.find(
        (entry) => entry.gpg?.keyId === verdict.keyId || entry.ssh?.fingerprint === verdict.keyId,
      )?.login
    : undefined;
  return owner ? { ...verdict, login: owner } : verdict;
}

/** The REST shape of a verdict: GitHub's `verification` object. */
export function verificationJson(verdict: CommitSignatureVerdict) {
  if (verdict.verified) {
    return {
      verified: true,
      reason: "valid",
      signature: verdict.signature ?? null,
      payload: verdict.payload ?? null,
      verified_at: null,
    };
  }
  const reasons: Record<string, string> = {
    unsigned: "unsigned",
    unreadable: "unknown_signature_type",
    unsupported: "unknown_signature_type",
    unknown_key: "unknown_key",
    bad_signature: "invalid",
    // GitHub's reason for "the check could not run": not the same as an unsigned commit.
    unavailable: "gpgverify_unavailable",
  };
  return {
    // A signature with no registered key is not a verification failure a reader can act
    // on, but it is not a pass either: the key that made it is simply not known here.
    verified: false,
    reason: reasons[verdict.reason ?? "unsigned"] ?? "unsigned",
    signature: verdict.signature ?? null,
    payload: verdict.payload ?? null,
    verified_at: null,
  };
}

export function gpgKeyJson(deps: ApiDeps, record: GpgKeyRecord) {
  const id = numericId(record.id);
  return {
    id,
    node_id: nodeId("GpgKey", id),
    primary_key_id: null,
    key_id: record.keyId,
    fingerprint: record.fingerprint,
    raw_key: record.armored,
    emails: record.emails.map((email) => ({
      email,
      verified: false,
      primary: false,
    })),
    subkeys: [],
    can_sign: true,
    can_encrypt_comms: false,
    can_encrypt_storage: false,
    can_certify: false,
    created_at: new Date(record.createdAt * 1000).toISOString(),
    expires_at: null,
    revoked: false,
    url: `${deps.apiBaseUrl}/user/gpg_keys/${id}`,
  };
}

export function sshKeyJson(deps: ApiDeps, record: SshSigningKeyRecord) {
  const id = numericId(record.id);
  return {
    id,
    key: record.key,
    title: record.title,
    created_at: new Date(record.createdAt * 1000).toISOString(),
    url: `${deps.apiBaseUrl}/user/ssh_signing_keys/${id}`,
  };
}

/** The email addresses on a key, which is what the page lists it by. */
export function emailsOf(key: OpenPgpKey): string[] {
  const out: string[] = [];
  for (const userId of key.userIds) {
    const match = /<([^>]+)>/.exec(userId);
    if (match?.[1]) out.push(match[1].toLowerCase());
  }
  return [...new Set(out)];
}
