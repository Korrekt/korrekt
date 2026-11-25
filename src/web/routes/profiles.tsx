import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { ExplorePage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerProfiles(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer, profilePage } = rt;
  web.get("/users/:login", (c) => profilePage(c, c.req.param("login")));

  /**
   * `/{login}` is the address people type, and for a person it is their profile.
   *
   * A group is not answered here even when the key matches: groups are derived from
   * `korrekt:<key>:*` claims, so an identity and a group can share a name, and a group
   * record would then shadow the person it is named after. Groups live under `/groups`,
   * where every link in the UI already points.
   */
  /**
   * Registered before `/:login`, or the catch-all claims the address and renders a person
   * called "explore". Public repositories only: this page is for anyone, signed in or not.
   */
  web.get("/explore", async (c) => {
    const login = await viewer(c);
    const all = (await apiJson<RepoJson[]>(c, "/repositories?per_page=100")) ?? [];
    const repos = all
      .filter((repo) => repo.visibility === "public")
      .sort((left, right) =>
        (right.pushed_at ?? right.updated_at ?? "").localeCompare(
          left.pushed_at ?? left.updated_at ?? "",
        ),
      );
    return c.render(<ExplorePage repos={repos} viewer={login} />, {
      title: "Explore",
      viewer: login ? { login } : null,
    });
  });

  web.get("/:login", (c) => profilePage(c, c.req.param("login")));
}
