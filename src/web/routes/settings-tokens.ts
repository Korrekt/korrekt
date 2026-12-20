import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { mintAccessToken } from "../../auth/access-token";
import { TOKEN_SCOPES } from "../../auth/scopes";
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

    // `all` is what turns repeated `scope` checkboxes into an array; without it the parser
    // keeps only the last one.
    const form = await c.req.parseBody({ all: true });
    const name = String(form.name ?? "").trim();
    if (!name) return c.text("Give the token a name.\n", 422);
    if (name.length > 80) return c.text("Keep the name to 80 characters or fewer.\n", 422);

    const days = Math.min(365, Math.max(1, Math.floor(Number(form.days ?? "90")) || 90));

    // The form's scope checkboxes (0069). A name outside the vocabulary is refused rather
    // than dropped: a token silently narrower than the one the person posted would print
    // back a scope list they did not choose. The order is the vocabulary's, not the
    // browser's, so the same choice always stores the same row.
    const picked =
      form.scope === undefined
        ? []
        : Array.isArray(form.scope)
          ? form.scope.map(String)
          : [String(form.scope)];
    const unknown = picked.filter((scope) => !(TOKEN_SCOPES as readonly string[]).includes(scope));
    if (unknown.length > 0) return c.text(`Unknown scope: ${unknown.join(", ")}.\n`, 422);
    const scopes: string[] = TOKEN_SCOPES.filter((scope) => picked.includes(scope));
    // "None" cannot be stored: an empty list is what a pre-0069 row carries, and
    // `effectiveTokenScopes` reads that as the whole vocabulary. The page says so.
    if (scopes.length === 0) return c.text("Pick at least one scope.\n", 422);

    const now = deps.now();
    const minted = mintAccessToken({
      name,
      sub: claims.sub,
      login: claims.login,
      groups: claims.groups,
      scopes,
      now,
      expiresAt: now + days * 86_400,
    });
    await registry.create(minted.record, minted.hash);

    // The record's id and label, never the secret or its hash (0067).
    await auditWeb(c, deps, {
      action: "token.create",
      claims,
      target: claims.login,
      detail: { id: minted.record.id, name, days, scopes, source: "browser" },
    });

    return renderTokens(c, claims, { token: minted.token });
  });
}
