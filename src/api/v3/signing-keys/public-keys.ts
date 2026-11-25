import type { Hono } from "hono";

import { sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { gpgKeyJson, sshKeyJson } from "./shared";

export function registerPublicSigningKeyRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
