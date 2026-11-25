import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { ANONYMOUS_CLAIMS } from "../../auth/authenticate";
import { isAdmin as isAdminAccess } from "../../policy/access";
import { ConfirmPage } from "../pages";

export function registerAdminRevocations(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiAnswer, viewer, fail, sessionClaims, accessOf } = rt;
  web.post("/admin/revocations", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    if (!isAdminAccess(await accessOf(claims))) {
      return c.text("Admin access is required.\n", 403);
    }
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the revocation first. Nothing was changed.\n", 422);
    }
    const jti = String(form.jti ?? "").trim();
    if (!jti) return c.text("A token identifier is required.\n", 422);
    const answer = await apiAnswer(c, "/admin/revocations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jti,
        ...(String(form.sub ?? "").trim() ? { sub: String(form.sub).trim() } : {}),
        ...(String(form.reason ?? "").trim() ? { reason: String(form.reason).trim() } : {}),
      }),
    });
    if (!answer.ok) {
      return fail(c, answer.status, answer.message ?? "Could not revoke the token.", {
        title: "Admin",
        viewer: { login },
      });
    }
    return c.redirect("/admin", 303);
  });

  web.get("/admin/revocations/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    if (!isAdminAccess(await accessOf(claims))) {
      return c.text("Admin access is required.\n", 403);
    }
    const jti = (c.req.query("jti") ?? "").trim();
    if (!jti) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Un-revoke token"
        description="Admin · revocations"
        meta={jti}
        consequence="This token is accepted again until it expires. Only do this when the revocation was a mistake."
        action="/admin/revocations/delete"
        fields={[
          ["jti", jti],
          ["confirm", "1"],
        ]}
        submit="Un-revoke token"
        cancelHref="/admin"
        cancelLabel="Keep it revoked"
        note="Nothing changes until you click."
      />,
      { title: "Un-revoke token", viewer: { login } },
    );
  });

  web.post("/admin/revocations/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const claims = (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;
    if (!isAdminAccess(await accessOf(claims))) {
      return c.text("Admin access is required.\n", 403);
    }
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm that this token should work again. Nothing was changed.\n", 422);
    }
    await apiCall(c, `/admin/revocations/${encodeURIComponent(String(form.jti ?? ""))}`, {
      method: "DELETE",
    });
    return c.redirect("/admin", 303);
  });
}
