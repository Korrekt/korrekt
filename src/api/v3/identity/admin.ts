import type { Hono } from "hono";

import { IdentityError } from "../../../identity/service";
import { identityFor } from "../../../identity/registry";
import { accessOf, apiError, forbidden, isAdmin, type ApiDeps, type ApiEnv } from "../helpers";
import { failure, jsonBody, text } from "./shared";

export function registerIdentityAdminRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const identity = () => identityFor(deps.store);

  api.get("/admin/identity", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const service = identity();
    return c.json({
      settings: await service.policy(),
      providers: await service.listProviders(),
    });
  });

  api.patch("/admin/identity/settings", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    if (!body) return apiError(c, 422, "A JSON body is required.");
    try {
      const claims = c.get("claims");
      const policy = await identity().updatePolicy(body, {
        sub: claims.sub,
        login: claims.login,
      });
      return c.json({ settings: policy });
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  /**
   * An administrator creates an account and receives its first sign-in code (0079).
   *
   * This is how an account exists on a deployment with no identity provider. The code is
   * returned once, to be handed over out of band; the person spends it and enrols a
   * passkey. There is no password and nothing is emailed (0074).
   */
  api.post("/admin/identity/accounts", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    if (!body) return apiError(c, 422, "A JSON body is required.");
    const claims = c.get("claims");
    const actor = { sub: claims.sub, login: claims.login };
    try {
      const account = await identity().createAccount(
        {
          login: typeof body.login === "string" ? body.login : "",
          ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
        },
        actor,
      );
      const minted = await identity().mintSignInCode({
        login: account.login,
        actor,
        reason: "first sign-in",
      });
      return c.json({ login: account.login, code: minted.code, expiresAt: minted.expiresAt }, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.get("/admin/identity/providers", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    return c.json({ providers: await identity().listProviders() });
  });

  api.post("/admin/identity/providers", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    if (!body) return apiError(c, 422, "A JSON body is required.");
    try {
      const claims = c.get("claims");
      const view = await identity().saveProvider(
        {
          ...(text(body.id, 60) ? { id: text(body.id, 60) as string } : {}),
          name: text(body.name, 80) ?? "",
          issuer: text(body.issuer, 300) ?? "",
          clientId: text(body.clientId, 300) ?? "",
          ...(body.clientSecret === null || typeof body.clientSecret === "string"
            ? { clientSecret: body.clientSecret as string | null }
            : {}),
          ...(text(body.groupsClaim, 80) ? { groupsClaim: text(body.groupsClaim, 80) } : {}),
          ...(typeof body.groupMapping === "object" && body.groupMapping !== null
            ? { groupMapping: body.groupMapping as Record<string, string> }
            : {}),
          ...(body.unmappedGroups === "keep" || body.unmappedGroups === "drop"
            ? { unmappedGroups: body.unmappedGroups }
            : {}),
          ...(typeof body.autoProvision === "boolean" ? { autoProvision: body.autoProvision } : {}),
          ...(typeof body.autoLink === "boolean" ? { autoLink: body.autoLink } : {}),
          ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(body.internalUrl === null || typeof body.internalUrl === "string"
            ? { internalUrl: body.internalUrl as string | null }
            : {}),
        },
        { sub: claims.sub, login: claims.login },
      );
      return c.json(view, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.delete("/admin/identity/providers/:id", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const claims = c.get("claims");
    const removed = await identity().removeProvider(c.req.param("id"), {
      sub: claims.sub,
      login: claims.login,
    });
    if (!removed) return apiError(c, 404, "Not Found");
    return c.body(null, 204);
  });
}

/**
 * The administrator's one-time sign-in code, registered separately because the original
 * declared it after the person's own code route. Route order is part of the split's
 * contract, so it stays where it was.
 */
export function registerIdentityAdminSignInCodeRoute(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const identity = () => identityFor(deps.store);

  api.post("/admin/identity/sign-in-codes", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    if (!login) return apiError(c, 422, "A login is required.");
    try {
      const claims = c.get("claims");
      const minted = await identity().mintSignInCode({
        login,
        actor: { sub: claims.sub, login: claims.login },
        ...(text(body?.reason, 200) ? { reason: text(body?.reason, 200) as string } : {}),
      });
      // The plaintext is returned once and never stored in this form.
      return c.json({ login, code: minted.code, expiresAt: minted.expiresAt }, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });
}
