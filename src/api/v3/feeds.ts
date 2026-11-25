import type { Hono } from "hono";

import { atomFeed } from "../../lib/atom";
import { accessFromClaims, canRead } from "../../policy/access";
import { activityFeed, repositoryActivity } from "../../policy/activity";
import { hiddenFor } from "./blocks";
import { apiError, apiUrl, type ApiContext, type ApiDeps, type ApiEnv } from "./helpers";
import { visibilityOf, type RepositoryMeta } from "../../store/types";

/**
 * Atom feeds (0084).
 *
 * GitHub's five URLs, each answering something this forge can actually derive: a
 * repository's records, a person's public activity, and the authenticated reader's
 * timeline. There is no event table, so a feed entry is an issue, a pull or a release —
 * the records the store holds — and the feed says so rather than inventing history.
 *
 * A public feed is readable without a credential; the timeline and the current-user feeds
 * need one, and answer 401 otherwise, which is what a feed reader pointed at them will
 * report. Nothing private is served by a public route: a repository the caller cannot read
 * is a 404, the same answer every other route gives.
 */
export function registerFeedRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const xml = (c: ApiContext, body: string) =>
    c.body(body, 200, {
      "content-type": "application/atom+xml; charset=utf-8",
      // A feed is a read of live records; a stale copy in a proxy is worse than a fetch.
      "cache-control": "no-cache",
    });

  const feedFor = async (
    c: ApiContext,
    title: string,
    link: string,
    items: Awaited<ReturnType<typeof activityFeed>>,
  ) =>
    xml(
      c,
      atomFeed({
        id: c.req.url,
        title,
        link,
        updated: items[0]?.updated ?? deps.now(),
        entries: items,
      }),
    );

  /** Every repository this reader may see, for the timeline. */
  const readableRepositories = async (c: ApiContext): Promise<RepositoryMeta[]> => {
    const claims = c.get("claims");
    const access = await accessFromClaims(deps.store, claims);
    const metas = await deps.store.repositories.list();
    return metas.filter((meta) => canRead(access, meta.key, meta));
  };

  /** The advertised URLs, and only the ones this deployment serves. */
  api.get("/feeds", (c) => {
    const base = apiUrl(deps, "/feeds");
    return c.json({
      timeline_url: `${base}/timeline`,
      // GitHub's own template spelling: the reader substitutes a login.
      user_url: `${base}/users/{user}`,
      current_user_public_url: `${base}/current_user_public`,
      current_user_url: `${base}/current_user`,
      current_user_actor_url: `${base}/current_user_actor`,
      // Nothing here has an organisation feed, advisories or discussions, and an empty
      // string is the honest answer GitHub itself uses for an absent capability.
      current_user_organization_url: "",
      current_user_organization_urls: [],
      security_advisories_url: "",
      repository_discussions_url: "",
      repository_discussions_category_url: "",
    });
  });

  /** A repository's own records. Public repositories answer anonymously. */
  api.get("/feeds/repos/*", async (c) => {
    const rest = c.req.path.slice(c.req.path.indexOf("/feeds/repos/") + "/feeds/repos/".length);
    const key = rest
      .replace(/\.atom$/, "")
      .split("/")
      .filter(Boolean)
      .join("/");
    const meta = key ? await deps.store.repositories.get(key) : undefined;
    if (!meta) return c.json({ message: "Not Found" }, 404);

    const claims = c.get("claims");
    const access = await accessFromClaims(deps.store, claims);
    if (!canRead(access, meta.key, meta)) return c.json({ message: "Not Found" }, 404);

    const items = await repositoryActivity(deps, meta);
    return feedFor(c, `${meta.key} activity`, `${deps.publicUrl}/${meta.key}`, items);
  });

  /** One person's activity in public repositories, which needs no credential. */
  api.get("/feeds/users/*", async (c) => {
    const rest = c.req.path.slice(c.req.path.indexOf("/feeds/users/") + "/feeds/users/".length);
    const login = decodeURIComponent(rest.replace(/\.atom$/, "").replace(/\/+$/, ""));
    if (!login) return c.json({ message: "Not Found" }, 404);

    const metas = (await deps.store.repositories.list()).filter(
      (meta) => visibilityOf(meta) === "public",
    );
    const items = await activityFeed(deps, metas, { login, publicOnly: true });
    return feedFor(c, `${login} on Korrekt`, `${deps.publicUrl}/users/${login}`, items);
  });

  /** The authenticated reader's timeline: every record in every repository they can read. */
  api.get("/feeds/timeline", async (c) => {
    if (!c.get("claims").login) return apiError(c, 401, "Requires authentication");
    const metas = await readableRepositories(c);
    // 0087: a blocked person's work is out of the blocker's timeline. Their records stay
    // where they are — the block hides, it does not delete — and everyone else still sees
    // them.
    const hide = await hiddenFor(deps.store, c.get("claims").login);
    const items = await activityFeed(deps, metas, hide.length > 0 ? { hide } : {});
    return feedFor(c, "Timeline", deps.publicUrl, items);
  });

  /**
   * The reader's own activity. `current_user_public` is the same records restricted to
   * public repositories — GitHub draws that line, and a feed URL is easy to share by
   * mistake, so the difference is kept rather than aliased away.
   */
  const currentUser = (publicOnly: boolean) => async (c: ApiContext) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    const metas = publicOnly
      ? (await deps.store.repositories.list()).filter((meta) => visibilityOf(meta) === "public")
      : await readableRepositories(c);
    const items = await activityFeed(deps, metas, { login, publicOnly });
    return feedFor(c, `${login}'s activity`, `${deps.publicUrl}/users/${login}`, items);
  };

  api.get("/feeds/current_user", currentUser(false));
  api.get("/feeds/current_user_public", currentUser(true));
  // GitHub separates "as an actor" from "what I follow"; this forge has one collection of
  // records, so the actor feed is the same answer and the URL stays for clients.
  api.get("/feeds/current_user_actor", currentUser(false));
}
