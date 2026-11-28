import type { Hono } from "hono";

import type { WebRuntime } from "../runtime/chain";
import type { WebContext } from "../runtime/types";
import { auditWeb } from "../runtime/audit-web";

export function registerRepoSettingsIcon(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer, storeAvatar, deps } = rt;

  /**
   * The icon is settings, so the answer is the one the settings page already used: the
   * API's `admin` permission (0005). Checking it here as well means a form posted from a
   * stale tab is refused rather than obeyed.
   */
  async function canAdminister(c: WebContext, key: string): Promise<boolean> {
    const repo = await apiJson<{ permissions?: { admin?: boolean } }>(c, `/repos/${key}`);
    return repo?.permissions?.admin === true;
  }

  web.post("/:owner/:repo/settings/icon", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    if (!(await canAdminister(c, key))) {
      return c.text("Only a repository admin can change its icon.\n", 403);
    }

    const form = await c.req.parseBody();
    // The same helper the account and group avatars use (0061): what is stored is the
    // 256×256 JPEG this process made, never the uploaded bytes.
    const stored = await storeAvatar(key, form.avatar);
    if (!stored.ok) return c.text(`${stored.message}\n`, 422);

    await auditWeb(c, deps, {
      action: "repo.icon",
      claims: { sub: login, login },
      scope: key,
      target: key,
      detail: { contentType: stored.contentType, bytes: stored.bytes },
    });
    return c.redirect(`/${key}/settings/general?status=saved`, 303);
  });

  web.post("/:owner/:repo/settings/icon/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    if (!(await canAdminister(c, key))) {
      return c.text("Only a repository admin can change its icon.\n", 403);
    }

    const existing = await deps.deps.store.avatars.get(key);
    if (existing) {
      // The record goes first, as it does for a person (0061): the bytes are unnamed
      // afterwards and can be collected, where a record naming missing bytes is a broken
      // image on every page that draws the repository.
      await deps.deps.store.avatars.delete(key, existing.version);
      await auditWeb(c, deps, {
        action: "repo.icon",
        claims: { sub: login, login },
        scope: key,
        target: key,
        detail: { removed: true },
      });
    }
    return c.redirect(`/${key}/settings/general?status=removed`, 303);
  });
}
