import type { Hono } from "hono";

import { IdentityError } from "../../../identity/service";
import { identityFor } from "../../../identity/registry";
import { apiError, type ApiDeps, type ApiEnv } from "../helpers";
import { failure } from "./shared";

export function registerSignInCodeRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const identity = () => identityFor(deps.store);

  /**
   * A signed-in person mints a code for a device that is not signed in. The actor is the
   * account, so the service gives it the short lifetime: it is meant to be typed now.
   */
  api.post("/user/sign-in-codes", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    try {
      const minted = await identity().mintSignInCode({
        login: claims.login,
        actor: { sub: claims.sub, login: claims.login },
      });
      // The plaintext is returned once and never stored in this form.
      return c.json({ login: claims.login, code: minted.code, expiresAt: minted.expiresAt }, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });
}
