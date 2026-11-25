import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { AdminIdentityPage } from "../admin-identity";
import { Icon } from "../icons";
import { ConfirmPage } from "../pages";
import type { AdminProvider } from "../admin-identity";

export function registerAdminIdentity(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiAnswer, apiJson, viewer, fail } = rt;
  web.get("/admin/identity", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const answer = await apiAnswer<{ providers: AdminProvider[] }>(c, "/admin/identity/providers");
    // The admin namespace answers a non-administrator with 404, so no answer here means
    // "not you" before it means "not now".
    if (!answer.ok) {
      return fail(c, 403, "Admin access is required.", {
        title: "Identity",
        viewer: { login },
      });
    }

    const status = c.req.query("status");
    const minted =
      status === "minted"
        ? {
            login: c.req.query("login") ?? "",
            code: c.req.query("code") ?? "",
            expiresAt: Number(c.req.query("expires") ?? 0),
          }
        : undefined;

    return c.render(
      <AdminIdentityPage
        providers={answer.data?.providers ?? []}
        {...(minted ? { minted } : {})}
        {...(status === "added" ? { flash: "Provider added." } : {})}
        {...(status === "removed" ? { flash: "Provider removed." } : {})}
      />,
      { title: "Identity", viewer: { login } },
    );
  });

  web.post("/admin/identity/providers", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();

    const answer = await apiAnswer<AdminProvider>(c, "/admin/identity/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? "").trim(),
        issuer: String(form.issuer ?? "").trim(),
        clientId: String(form.clientId ?? "").trim(),
        clientSecret: String(form.clientSecret ?? ""),
        groupsClaim: String(form.groupsClaim ?? "").trim() || undefined,
        unmappedGroups: form.unmappedGroups === "keep" ? "keep" : "drop",
        enabled: form.enabled === "1",
        autoProvision: form.autoProvision === "1",
      }),
    });
    if (!answer.ok) {
      return c.render(
        <AdminIdentityPage
          providers={
            (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))
              ?.providers ?? []
          }
          error={answer.message ?? "The provider was refused."}
        />,
        { title: "Identity", viewer: { login } },
      );
    }
    return c.redirect("/admin/identity?status=added", 303);
  });

  web.get("/admin/identity/providers/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const id = (c.req.query("id") ?? "").trim();
    const providers =
      (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))?.providers ??
      [];
    const provider = providers.find((entry) => entry.id === id);
    if (!provider) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${provider.name}`}
        description="Admin · identity"
        meta={provider.issuer}
        consequence="This provider stops offering sign-in. Accounts it created keep working with a passkey or a one-time code from an administrator."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every account and its links to other providers.
            </li>
            <li>
              <Icon name="check" size={18} />
              One-time codes already issued.
            </li>
          </ul>
        }
        action="/admin/identity/providers/delete"
        fields={[
          ["id", provider.id],
          ["confirm", "1"],
        ]}
        submit={`Remove ${provider.name}`}
        cancelHref="/admin/identity"
        cancelLabel="Keep provider"
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${provider.name}`, viewer: { login } },
    );
  });

  web.post("/admin/identity/providers/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const id = String(form.id ?? "").trim();
    if (!id) return c.redirect("/admin/identity", 303);

    const answer = await apiCall(c, `/admin/identity/providers/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    return c.redirect(`/admin/identity${answer.ok ? "?status=removed" : "?status=refused"}`, 303);
  });

  web.post("/admin/identity/sign-in-codes", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();

    const answer = await apiAnswer<{ login: string; code: string; expiresAt: number }>(
      c,
      "/admin/identity/sign-in-codes",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          login: String(form.login ?? "").trim(),
          ...(String(form.reason ?? "").trim() ? { reason: String(form.reason) } : {}),
        }),
      },
    );
    if (!answer.ok || !answer.data) {
      return c.render(
        <AdminIdentityPage
          providers={
            (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))
              ?.providers ?? []
          }
          error={
            (answer.ok ? undefined : answer.message) ??
            "The code could not be minted for that login."
          }
        />,
        { title: "Identity", viewer: { login } },
      );
    }

    // The code is shown once, in the URL of the redirect the operator lands on. It is not
    // stored anywhere in plaintext, so a page reload loses it — which is the point.
    const query = new URLSearchParams({
      status: "minted",
      login: answer.data.login,
      code: answer.data.code,
      expires: String(answer.data.expiresAt),
    });
    return c.redirect(`/admin/identity?${query.toString()}`, 303);
  });

  /**
   * An administrator creates an account and lands on the page that shows its first
   * sign-in code (0079). The code is in the redirect for the same reason the mint route
   * puts it there: it is shown once, because nothing keeps the plaintext.
   */
  web.post("/admin/identity/accounts", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const answer = await apiAnswer<{ login: string; code: string; expiresAt: number }>(
      c,
      "/admin/identity/accounts",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          login: String(form.login ?? "").trim(),
          ...(String(form.displayName ?? "").trim()
            ? { displayName: String(form.displayName).trim() }
            : {}),
        }),
      },
    );
    if (!answer.ok || !answer.data) {
      return c.render(
        <AdminIdentityPage
          providers={
            (await apiJson<{ providers: AdminProvider[] }>(c, "/admin/identity/providers"))
              ?.providers ?? []
          }
          error={
            (answer.ok ? undefined : answer.message) ??
            "The account could not be created with that login."
          }
        />,
        { title: "Identity", viewer: { login } },
      );
    }
    const query = new URLSearchParams({
      status: "minted",
      login: answer.data.login,
      code: answer.data.code,
      expires: String(answer.data.expiresAt),
    });
    return c.redirect(`/admin/identity?${query.toString()}`, 303);
  });
}
