import type { Hono } from "hono";

import { StarsPage } from "../pages";
import type { WebRuntime } from "../runtime/chain";
import type { RepoJson } from "../runtime/types";

/**
 * `/stars` — the reader's own starred repositories.
 *
 * The star records already existed; what was missing was the address they add up to.
 * Only the reader's own list is drawn: a star is a bookmark, and `GET /user/starred` is
 * the signed-in person's, so there is nothing here to decide about somebody else's.
 *
 * A visitor is sent to sign in like `/home`, rather than shown an empty page that reads
 * as "you starred nothing" when the truth is "there is nobody to be".
 */
export function registerStars(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer } = rt;

  web.get("/stars", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const repos = (await apiJson<RepoJson[]>(c, "/user/starred?per_page=100")) ?? [];
    return c.render(<StarsPage repos={repos} />, { title: "Stars", viewer: { login } });
  });
}
