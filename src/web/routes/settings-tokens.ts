import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { ACCESS_TOKEN_SCOPES, mintAccessToken } from "../../auth/access-token";
import { auditWeb } from "../runtime/audit-web";

export function registerSettingsTokens(web: Hono, rt: WebRuntime): void {
  const { deps, tokenRegistry, renderTokens, sessionClaims } = rt;
  web.get("/settings/tokens", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const status = c.req.query("status");
    const flash =
      status === "revoked"
        ? "Token revoked."
        : status === "already"
          ? "That token was already revoked."
          : undefined;
    return renderTokens(c, claims, flash ? { flash } : {});
  });

  web.post("/settings/tokens", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const form = await c.req.parseBody();
    const name = String(form.name ?? "").trim();
    if (!name) return c.text("Give the token a name.\n", 422);
    if (name.length > 80) return c.text("Keep the name to 80 characters or fewer.\n", 422);

    const days = Math.min(365, Math.max(1, Math.floor(Number(form.days ?? "90")) || 90));
    const now = deps.now();
    const minted = mintAccessToken({
      name,
      sub: claims.sub,
      login: claims.login,
      groups: claims.groups,
      scopes: ACCESS_TOKEN_SCOPES,
      now,
      expiresAt: now + days * 86_400,
    });
    await registry.create(minted.record, minted.hash);

    // The record's id and label, never the secret or its hash (0067).
    await auditWeb(c, deps, {
      action: "token.create",
      claims,
      target: claims.login,
      detail: { id: minted.record.id, name, days, source: "browser" },
    });

    return renderTokens(c, claims, { token: minted.token });
  });
}
