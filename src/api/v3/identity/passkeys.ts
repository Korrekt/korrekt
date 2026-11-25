import type { Hono } from "hono";

import { IdentityError } from "../../../identity/service";
import { identityFor } from "../../../identity/registry";
import type { RegistrationResponse } from "../../../identity/webauthn";
import { apiError, type ApiDeps, type ApiEnv } from "../helpers";
import { failure, jsonBody, text } from "./shared";

export function registerPasskeyRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const identity = () => identityFor(deps.store);

  api.get("/user/passkeys", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    return c.json({ passkeys: await identity().listPasskeys(login) });
  });

  api.post("/user/passkeys/options", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    try {
      const profile = await deps.store.users.get(claims.login);
      const result = await identity().beginPasskeyRegistration(claims.login, profile?.displayName);
      return c.json(result);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.post("/user/passkeys", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const body = await jsonBody(c);
    const credential = body?.credential as RegistrationResponse | undefined;
    const challengeId = text(body?.challengeId, 80);
    if (!credential || !challengeId) {
      return apiError(c, 422, "challengeId and credential are required.");
    }
    try {
      const view = await identity().finishPasskeyRegistration(claims.login, {
        ...(text(body?.name, 60) ? { name: text(body?.name, 60) as string } : {}),
        challengeId,
        credential,
      });
      return c.json(view, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.delete("/user/passkeys/:id", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const removed = await identity().removePasskey(claims.login, c.req.param("id"));
    if (!removed) return apiError(c, 404, "Not Found");
    return c.body(null, 204);
  });
}
