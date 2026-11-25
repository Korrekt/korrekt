import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";
import { SecuritySettingsPage } from "../security";
import type { PasskeySummary } from "../security";

export function registerSettingsSecurity(web: Hono, rt: WebRuntime): void {
  const { deps, apiAnswer, apiJson, tokenRegistry, sessionClaims } = rt;
  web.get("/settings/security", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const listed = await apiJson<{ passkeys: PasskeySummary[] }>(c, "/user/passkeys");
    const status = c.req.query("status");
    return c.render(
      <SecuritySettingsPage
        passkeys={listed?.passkeys ?? []}
        flash={
          status === "added"
            ? "Passkey added."
            : status === "removed"
              ? "Passkey removed."
              : undefined
        }
        error={
          status === "refused"
            ? "That change could not be saved. Nothing on this account changed."
            : undefined
        }
      />,
      { title: "Settings", viewer: { login: claims.login } },
    );
  });

  /**
   * A code for a device that is not signed in. Rendered, not redirected: a credential in
   * a query string ends up in history and in every log that records the address.
   */
  web.post("/settings/security/sign-in-code", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const minted = await apiAnswer<{ login: string; code: string; expiresAt: number }>(
      c,
      "/user/sign-in-codes",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    const listed = await apiJson<{ passkeys: PasskeySummary[] }>(c, "/user/passkeys");
    return c.render(
      <SecuritySettingsPage
        passkeys={listed?.passkeys ?? []}
        {...(minted.ok && minted.data ? { code: minted.data } : {})}
        error={
          minted.ok
            ? undefined
            : (minted.message ?? "The code could not be minted. Nothing on this account changed.")
        }
      />,
      { title: "Settings", viewer: { login: claims.login } },
    );
  });

  /**
   * The WebAuthn ceremony runs in the browser, so these three routes exist to stand in
   * front of the API: the session cookie is host-only on the web origin and is therefore
   * never sent to the API host, and the browser cannot read it to turn it into a bearer
   * token either.
   */
  web.post("/settings/security/passkeys/options", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.json({ message: "Sign in first." }, 401);
    const answer = await apiAnswer<Record<string, unknown>>(c, "/user/passkeys/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (!answer.ok) {
      return c.json(
        { message: answer.message ?? "The passkey could not be started." },
        answer.status as never,
      );
    }
    return c.json(answer.data ?? {});
  });

  web.post("/settings/security/passkeys", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.json({ message: "Sign in first." }, 401);
    const answer = await apiAnswer<PasskeySummary>(c, "/user/passkeys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: await c.req.text(),
    });
    if (!answer.ok) {
      return c.json(
        { message: answer.message ?? "The passkey was refused." },
        answer.status as never,
      );
    }
    return c.json(answer.data ?? {}, 201);
  });

  web.get("/settings/security/passkeys/delete", async (c) => {
    // The row action names the passkey; this page states what removing it costs.

    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const id = (c.req.query("id") ?? "").trim();
    const listed = await apiJson<{ passkeys: PasskeySummary[] }>(c, "/user/passkeys");
    const passkey = listed?.passkeys.find((entry) => entry.id === id);
    if (!passkey) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${passkey.name}`}
        description="Settings · security"
        consequence="This device can no longer sign in with that passkey. If it was your only way back in, use another passkey, a one-time code from a device that is signed in, or ask an administrator."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your account and every other passkey.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your access tokens and email addresses.
            </li>
          </ul>
        }
        action="/settings/security/passkeys/delete"
        fields={[
          ["id", passkey.id],
          ["confirm", "1"],
        ]}
        submit={`Remove ${passkey.name}`}
        cancelHref="/settings/security"
        cancelLabel="Keep passkey"
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${passkey.name}`, viewer: { login: claims.login } },
    );
  });

  web.post("/settings/security/passkeys/delete", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const id = String(form.id ?? "").trim();
    if (!id) return c.redirect("/settings/security", 303);

    const answer = await apiAnswer(c, `/user/passkeys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    // The answer, not the list afterwards, is the evidence: an id that was never there is
    // absent for the same reason a removed one is, and reporting that as success would be
    // a page congratulating itself over someone else's credential.
    return c.redirect(
      `/settings/security${answer.ok ? "?status=removed" : "?status=refused"}`,
      303,
    );
  });

  web.get("/settings/tokens/:id/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const record = await registry.get(c.req.param("id"));
    // Another person's token answers like one that does not exist: a revocation page is
    // not a way to learn which ids are held.
    if (!record || record.sub !== claims.sub) return c.text("No such token.\n", 404);

    return c.render(
      <ConfirmPage
        title={`Revoke token "${record.name}"`}
        description="Settings · access tokens"
        meta={`Expires ${new Date(record.expiresAt * 1000).toISOString().slice(0, 10)}`}
        consequence="The next request with this token is refused. Any client holding it — gh, a script, a CI job — stops working."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Its row in Revoked tokens, with its name and when you revoked it.
            </li>
            <li>
              <Icon name="check" size={18} />
              Every other token you hold, and your browser sessions.
            </li>
          </ul>
        }
        action="/settings/tokens/revoke"
        fields={[
          ["id", record.id],
          ["confirm", "1"],
        ]}
        submit="Revoke token"
        cancelHref="/settings/tokens"
        cancelLabel="Keep token"
        note="Nothing changes until you click."
      />,
      { title: "Revoke token", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/tokens/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const registry = tokenRegistry();
    if (!registry) return c.text("This deployment has no token registry.\n", 500);

    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the revocation first. Nothing was changed.\n", 422);
    }
    const id = String(form.id ?? "").trim();
    if (!id) return c.redirect("/settings/tokens", 303);

    // A token id is not a capability to revoke someone else's credential: the row must be
    // the caller's, and a row that is not theirs is answered like one that does not exist.
    const record = await registry.get(id);
    if (!record || record.sub !== claims.sub) return c.text("No such token.\n", 404);

    const revoked = await registry.revoke(id, deps.now());
    // A second revoke changes nothing, so it records nothing: an audit entry for a
    // mutation that did not happen is worse than none (0038).
    if (revoked) {
      await auditWeb(c, deps, {
        action: "token.revoke",
        claims,
        target: record.login,
        detail: { id: record.id, name: record.name },
      });
    }
    return c.redirect(`/settings/tokens?status=${revoked ? "revoked" : "already"}`, 303);
  });
}
