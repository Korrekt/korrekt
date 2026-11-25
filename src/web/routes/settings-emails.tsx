import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { enqueueMail } from "../../mail/outbox";
import { Icon } from "../icons";
import { ConfirmPage, EmailSettingsPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";

export function registerSettingsEmails(web: Hono, rt: WebRuntime): void {
  const { deps, apiCall, apiJson, viewer } = rt;
  web.get("/settings/emails", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const emails =
      (await apiJson<
        Array<{ email: string; primary: boolean; verified: boolean; visibility: string }>
      >(c, "/user/emails")) ?? [];
    return c.render(
      <EmailSettingsPage emails={emails} mailAvailable={Boolean(deps.deps.mailFrom)} />,
      {
        title: "Emails",
        viewer: { login },
      },
    );
  });

  web.post("/settings/emails", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const address = String(form.email ?? "")
      .trim()
      .toLowerCase();

    const added = await apiCall(c, "/user/emails", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: address }),
    });
    if (!added.ok) {
      return c.newResponse("That address could not be added.\n", added.status as never);
    }

    // Send the link through the transport from D37. Without a relay the address is added
    // unverified and the page says it cannot be proven here.
    const record = await deps.deps.store.users.get(login);
    const pending = (record?.emails ?? []).find(
      (entry) => entry.address === address && entry.token,
    );
    if (pending?.token && deps.deps.mailFrom) {
      const link = `${deps.publicUrl}/settings/emails/verify?token=${pending.token}`;
      enqueueMail(deps.deps.store, {
        to: address,
        from: deps.deps.mailFrom,
        subject: "Verify your email address",
        text: `Confirm ${address} on Korrekt:\n\n${link}\n`,
        about: "email verification",
        at: deps.now(),
      });
      await auditWeb(c, deps, {
        action: "email.add",
        claims: { sub: login, login },
        target: address,
        detail: { verification_sent: true },
      });
    }

    return c.redirect("/settings/emails?status=added", 303);
  });

  web.post("/settings/emails/primary", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    await apiCall(c, "/user/emails", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: String(form.email ?? ""), primary: true }),
    });
    return c.redirect("/settings/emails", 303);
  });

  web.get("/settings/emails/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const email = (c.req.query("email") ?? "").trim();
    if (!email) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Remove ${email}`}
        description="Settings · emails"
        consequence="This address stops being able to receive sign-in codes for this account. If it is your only verified address, you will need another way in."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your other email addresses.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your account, tokens and passkeys.
            </li>
          </ul>
        }
        action="/settings/emails/delete"
        fields={[
          ["email", email],
          ["confirm", "1"],
        ]}
        submit={`Remove ${email}`}
        cancelHref="/settings/emails"
        cancelLabel="Keep address"
        note="Nothing is removed until you click."
      />,
      { title: `Remove ${email}`, viewer: { login } },
    );
  });

  web.post("/settings/emails/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    await apiCall(c, `/user/emails?email=${encodeURIComponent(String(form.email ?? ""))}`, {
      method: "DELETE",
    });
    return c.redirect("/settings/emails", 303);
  });
}
