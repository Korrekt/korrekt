import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";

export function registerSettingsAvatar(web: Hono, rt: WebRuntime): void {
  const { deps, viewer, storeAvatar } = rt;
  web.post("/settings/avatar", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const form = await c.req.parseBody();
    const stored = await storeAvatar(login, form.avatar);
    if (!stored.ok) return c.text(`${stored.message}\n`, 422);

    await auditWeb(c, deps, {
      action: "profile.avatar",
      claims: { sub: login, login },
      target: login,
      detail: { type: stored.contentType, bytes: stored.bytes },
    });
    return c.redirect("/settings/profile?status=saved", 303);
  });

  /**
   * Deleting an avatar is an ordinary preference, not a tombstone: the next SSO sign-in
   * refills it from the provider (0061), which is why it is not labelled "remove
   * permanently".
   */
  web.get("/settings/avatar/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    return c.render(
      <ConfirmPage
        title="Remove your avatar"
        description="Profile · avatar"
        consequence="Your profile goes back to the generated mark for your handle. The uploaded image is deleted."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your name, bio and profile links.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your account and every repository you can reach.
            </li>
          </ul>
        }
        action="/settings/avatar/delete"
        fields={[["confirm", "1"]]}
        submit="Remove avatar"
        cancelHref="/settings/profile"
        cancelLabel="Keep avatar"
        note="Nothing is removed until you click."
      />,
      { title: "Remove your avatar", viewer: { login } },
    );
  });

  web.post("/settings/avatar/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const existing = await deps.deps.store.avatars.get(login);
    if (existing) {
      await deps.deps.store.avatars.delete(login, existing.version);
      await auditWeb(c, deps, {
        action: "profile.delete",
        claims: { sub: login, login },
        target: login,
        detail: { kind: "avatar" },
      });
    }
    return c.redirect("/settings/profile?status=removed", 303);
  });
}
