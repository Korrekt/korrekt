import type { Hono } from "hono";

import { OpenPgpError, type OpenPgpKey, parseOpenPgpPublicKeys } from "../../../lib/openpgp";
import { type SshSigningKey, SshSignatureError, parseSshPublicKey } from "../../../lib/sshsig";
import type { GpgKeyRecord, SshSigningKeyRecord } from "../../../store/types";
import {
  apiError,
  deleteWithAudit,
  numericId,
  putWithAudit,
  sendJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { emailsOf, gpgKeyJson, sshKeyJson } from "./shared";

export function registerUserSigningKeyRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
}
