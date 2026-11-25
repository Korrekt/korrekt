import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { SigningKeysPage } from "../keys";
import { NotificationSettingsPage } from "../pages";

export function registerSettingsNotifications(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, sessionClaims } = rt;
  web.get("/settings/notifications", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const prefs = await apiJson<{
      email_available: boolean;
      email: boolean;
      events: Record<string, boolean>;
      address: string | null;
    }>(c, "/user/notification-preferences");
    return c.render(
      <NotificationSettingsPage
        available={prefs?.email_available ?? false}
        email={prefs?.email ?? false}
        events={prefs?.events ?? {}}
        address={prefs?.address ?? null}
        saved={c.req.query("status") === "saved"}
      />,
      { title: "Notifications", viewer: { login } },
    );
  });

  web.post("/settings/notifications", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const email = form.email === "1";
    // The per-reason set is disabled while email is off, so a save in that state must
    // keep the choices instead of reading the absent fields as "nothing opted in". The
    // API's contract says the same: the master switch leaves the per-reason flags alone.
    let events: Record<string, boolean> = {};
    if (email) {
      for (const reason of [
        "assign",
        "review_requested",
        "mention",
        "comment",
        "state_change",
        "merge",
      ]) {
        events[reason] = form[`event_${reason}`] === "1";
      }
    } else {
      const current = await apiJson<{ events: Record<string, boolean> }>(
        c,
        "/user/notification-preferences",
      );
      // Without the stored set there is nothing to preserve, and writing an empty one
      // would be a silent reset of a choice the reader did not make.
      if (!current) {
        return c.text("Could not read the current notification settings\n", 502);
      }
      events = current.events ?? {};
    }
    const response = await apiCall(c, "/user/notification-preferences", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, events }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save notification settings\n", response.status as never);
    }
    return c.redirect("/settings/notifications?status=saved", 303);
  });

  /** Signing keys (0086): register a public key, list it, remove it. */
  web.get("/settings/keys", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const gpg =
      (await apiJson<
        Array<{
          id: number;
          key_id: string;
          fingerprint: string;
          emails: Array<{ email: string }>;
          created_at: string;
        }>
      >(c, "/user/gpg_keys")) ?? [];
    const ssh =
      (await apiJson<Array<{ id: number; key: string; title: string; created_at: string }>>(
        c,
        "/user/ssh_signing_keys",
      )) ?? [];
    const status = c.req.query("status");
    return c.render(
      <SigningKeysPage
        gpgKeys={gpg.map((key) => ({
          id: key.id,
          keyId: key.key_id,
          fingerprint: key.fingerprint,
          emails: key.emails.map((entry) => entry.email),
          createdAt: Math.floor(new Date(key.created_at).getTime() / 1000),
        }))}
        sshKeys={ssh.map((key) => ({
          id: key.id,
          title: key.title,
          key: key.key,
          createdAt: Math.floor(new Date(key.created_at).getTime() / 1000),
        }))}
        {...(status === "added"
          ? { flash: "Key added. Your next signed commit shows as verified." }
          : {})}
        {...(status === "removed" ? { flash: "Key removed." } : {})}
        {...(c.req.query("error") ? { error: c.req.query("error") as string } : {})}
      />,
      { title: "Signing keys", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/keys/gpg", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, "/user/gpg_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ armored_public_key: String(form.armored_key ?? "") }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return c.redirect(
        `/settings/keys?error=${encodeURIComponent(error.message ?? "That key was not added.")}`,
        303,
      );
    }
    return c.redirect("/settings/keys?status=added", 303);
  });

  web.post("/settings/keys/ssh", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, "/user/ssh_signing_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: String(form.key ?? ""), title: String(form.title ?? "") }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return c.redirect(
        `/settings/keys?error=${encodeURIComponent(error.message ?? "That key was not added.")}`,
        303,
      );
    }
    return c.redirect("/settings/keys?status=added", 303);
  });

  web.post("/settings/keys/gpg/:id/delete", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    await apiCall(c, `/user/gpg_keys/${c.req.param("id")}`, { method: "DELETE" });
    return c.redirect("/settings/keys?status=removed", 303);
  });

  web.post("/settings/keys/ssh/:id/delete", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    await apiCall(c, `/user/ssh_signing_keys/${c.req.param("id")}`, { method: "DELETE" });
    return c.redirect("/settings/keys?status=removed", 303);
  });
}
