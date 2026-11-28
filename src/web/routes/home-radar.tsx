import type { Hono } from "hono";

import { homeEvents, readWindow, windowMs } from "../home/events";
import { homeWatermark } from "./home-live";
import { repoHealth } from "../home/health";
import { RadarHome } from "../pages";
import type { WebRuntime } from "../runtime/chain";
import type { RepoJson } from "../runtime/types";

/**
 * `/home` — the radar (0106).
 *
 * The list of repositories is `/repositories`, because it is a place rather than a
 * starting point: `/` sends a person to `/home` unless their account says otherwise
 * (`homeDestination`), which is the one setting that makes a forge feel like theirs.
 */
export function registerRadarHome(web: Hono, rt: WebRuntime): void {
  const { deps, apiJson, viewer } = rt;
  const runtime = rt;

  web.get("/home", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const window = readWindow(c.req.query("window"));
    const now = deps.now();
    const since = now - windowMs(window);

    const repos =
      (await apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.map((repo) => repo.full_name) ??
      [];

    const { lanes, events } = await homeEvents({
      store: deps.deps.store,
      branches: async (repo) => {
        const answer = await deps.deps.enroute.listRefs(repo, ["refs/heads/"]);
        return answer.refs
          .filter((ref) => ref.name.startsWith("refs/heads/"))
          .map((ref) => ({ name: ref.name.slice("refs/heads/".length), at: ref.updatedAt }));
      },
      repos,
      now,
      since,
      viewer: login,
    });
    const health = await repoHealth(
      deps.deps.store,
      lanes.map((lane) => lane.repo),
      { now, since },
    );
    // The watermark this document was drawn from: the first event can then say "you are
    // already stale" without a second read (0096).
    const at = (await homeWatermark(runtime, repos)) ?? "";

    return c.render(
      <RadarHome
        viewer={login}
        window={window}
        since={since}
        now={now}
        lanes={lanes}
        health={health}
        total={events.length}
        mine={events.filter((event) => event.mine).length}
        repositories={repos.length}
        live={{ href: "/home/live", at }}
      />,
      { title: "Home", viewer: { login } },
    );
  });
}
