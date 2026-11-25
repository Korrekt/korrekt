/**
 * Signing keys, and what a commit's signature is worth (0086).
 *
 * A person registers the keys they sign with — an OpenPGP armored block or an SSH key line —
 * and a commit is verified against the keys of every account that could have made it. The
 * verdict names the key, and the key names the login, so "verified" is a statement about a
 * person and a key that a reader can check rather than a badge that appears from nowhere.
 */

import { type CommitSignatureVerdict, verifyCommitSignature } from "../../lib/commit-signature";
import { OpenPgpError, type OpenPgpKey, parseOpenPgpPublicKeys } from "../../lib/openpgp";
import { type SshSigningKey, SshSignatureError, parseSshPublicKey } from "../../lib/sshsig";
import type { GpgKeyRecord, SshSigningKeyRecord } from "../../store/types";
import {
  apiError,
  deleteWithAudit,
  nodeId,
  numericId,
  putWithAudit,
  sendJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import type { Hono } from "hono";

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

function gpgKeyJson(deps: ApiDeps, record: GpgKeyRecord) {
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

function sshKeyJson(deps: ApiDeps, record: SshSigningKeyRecord) {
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
function emailsOf(key: OpenPgpKey): string[] {
  const out: string[] = [];
  for (const userId of key.userIds) {
    const match = /<([^>]+)>/.exec(userId);
    if (match?.[1]) out.push(match[1].toLowerCase());
  }
  return [...new Set(out)];
}

export function registerSigningKeyRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
    return c.req
      .json<Record<string, unknown>>()
      .then((value) => (typeof value === "object" && value !== null ? value : undefined))
      .catch(() => undefined);
  }

  api.get("/user/gpg_keys", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const keys = (await deps.store.gpgKeys.list()).filter((key) => key.login === login);
    return sendJson(
      c,
      keys.map((key) => gpgKeyJson(deps, key)),
    );
  });

  api.post("/user/gpg_keys", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const body = await readJson(c);
    const armored = typeof body?.armored_public_key === "string" ? body.armored_public_key : "";
    if (!armored.includes("BEGIN PGP PUBLIC KEY BLOCK")) {
      return apiError(c, 422, "armored_public_key must be an armored OpenPGP public key.");
    }

    let parsed: OpenPgpKey[];
    try {
      parsed = await parseOpenPgpPublicKeys(armored);
    } catch (error) {
      if (!(error instanceof OpenPgpError)) throw error;
      return apiError(c, 422, "That key could not be read.");
    }
    const primary = parsed[0] as OpenPgpKey;
    const own = (await deps.store.gpgKeys.list()).filter((key) => key.login === login);
    if (own.some((key) => key.fingerprint === primary.fingerprint)) {
      return apiError(c, 422, "That key is already on this account.");
    }
    if (own.length >= 20) return apiError(c, 422, "An account can hold 20 signing keys.");
    if (await deps.store.gpgKeys.get(`${login}:${primary.fingerprint}`)) {
      return apiError(c, 422, "That key is already on this account.");
    }

    const record: GpgKeyRecord = {
      id: `${login}:${primary.fingerprint}`,
      version: 1,
      login,
      fingerprint: primary.fingerprint,
      keyId: primary.keyId,
      armored,
      emails: emailsOf(primary),
      createdAt: deps.now(),
    };
    // The key and the audit row go in together (rule 13). The scope is empty because a
    // signing key belongs to an account, not a repository.
    await putWithAudit(c, deps, deps.store.gpgKeys, record, 0, {
      action: "signing_key.add",
      scope: "",
      target: `@${login}#${primary.fingerprint}`,
      detail: { kind: "gpg", key_id: primary.keyId },
    });
    return sendJson(c, gpgKeyJson(deps, record), 201);
  });

  api.get("/user/gpg_keys/:id", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const wanted = Number(c.req.param("id"));
    const key = (await deps.store.gpgKeys.list()).find(
      (candidate) => candidate.login === login && numericId(candidate.id) === wanted,
    );
    if (!key) return apiError(c, 404, "Not Found");
    return sendJson(c, gpgKeyJson(deps, key));
  });

  api.delete("/user/gpg_keys/:id", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const wanted = Number(c.req.param("id"));
    const key = (await deps.store.gpgKeys.list()).find(
      (candidate) => candidate.login === login && numericId(candidate.id) === wanted,
    );
    if (!key) return apiError(c, 404, "Not Found");
    await deleteWithAudit(c, deps, deps.store.gpgKeys, key.id, key.version, {
      action: "signing_key.remove",
      scope: "",
      target: `@${login}#${key.fingerprint}`,
      detail: { kind: "gpg", key_id: key.keyId },
    });
    return c.body(null, 204);
  });

  api.get("/user/ssh_signing_keys", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const keys = (await deps.store.sshSigningKeys.list()).filter((key) => key.login === login);
    return sendJson(
      c,
      keys.map((key) => sshKeyJson(deps, key)),
    );
  });

  api.post("/user/ssh_signing_keys", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const body = await readJson(c);
    const line = typeof body?.key === "string" ? body.key.trim() : "";
    if (!line) return apiError(c, 422, "key is required.");

    let parsed: SshSigningKey;
    try {
      parsed = parseSshPublicKey(line);
    } catch (error) {
      if (!(error instanceof SshSignatureError)) throw error;
      return apiError(c, 422, "That key could not be read.");
    }
    const own = (await deps.store.sshSigningKeys.list()).filter((key) => key.login === login);
    if (own.some((key) => key.fingerprint === parsed.fingerprint)) {
      return apiError(c, 422, "That key is already on this account.");
    }
    if (own.length >= 20) return apiError(c, 422, "An account can hold 20 signing keys.");

    const record: SshSigningKeyRecord = {
      id: `${login}:${parsed.fingerprint}`,
      version: 1,
      login,
      fingerprint: parsed.fingerprint,
      key: line,
      title: typeof body?.title === "string" && body.title.trim() ? body.title.trim() : "Key",
      createdAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.sshSigningKeys, record, 0, {
      action: "signing_key.add",
      scope: "",
      target: `@${login}#${parsed.fingerprint.slice(0, 24)}`,
      detail: { kind: "ssh", key_type: parsed.type },
    });
    return sendJson(c, sshKeyJson(deps, record), 201);
  });

  api.get("/user/ssh_signing_keys/:id", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const wanted = Number(c.req.param("id"));
    const key = (await deps.store.sshSigningKeys.list()).find(
      (candidate) => candidate.login === login && numericId(candidate.id) === wanted,
    );
    if (!key) return apiError(c, 404, "Not Found");
    return sendJson(c, sshKeyJson(deps, key));
  });

  api.delete("/user/ssh_signing_keys/:id", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const wanted = Number(c.req.param("id"));
    const key = (await deps.store.sshSigningKeys.list()).find(
      (candidate) => candidate.login === login && numericId(candidate.id) === wanted,
    );
    if (!key) return apiError(c, 404, "Not Found");
    await deleteWithAudit(c, deps, deps.store.sshSigningKeys, key.id, key.version, {
      action: "signing_key.remove",
      scope: "",
      target: `@${login}#${key.fingerprint.slice(0, 24)}`,
      detail: { kind: "ssh" },
    });
    return c.body(null, 204);
  });

  // The public half: a reader asks what keys a person signs with, which is what makes a
  // badge checkable.
  api.get("/users/:login/gpg_keys", async (c) => {
    const login = c.req.param("login");
    const keys = (await deps.store.gpgKeys.list()).filter((key) => key.login === login);
    return sendJson(
      c,
      keys.map((key) => gpgKeyJson(deps, key)),
    );
  });

  api.get("/users/:login/ssh_signing_keys", async (c) => {
    const login = c.req.param("login");
    const keys = (await deps.store.sshSigningKeys.list()).filter((key) => key.login === login);
    return sendJson(
      c,
      keys.map((key) => sshKeyJson(deps, key)),
    );
  });
}
