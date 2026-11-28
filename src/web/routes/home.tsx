import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { HomePage } from "../pages";
import type { RepoJson } from "../runtime/types";

/**
 * `/` is a redirect, not a page (0106).
 *
 * Where it lands is the person's own choice — `homeDestination` on their account, the home
 * radar by default — because the right front page differs by workplace and guessing wrong
 * costs a click every time somebody opens the site. A visitor who is not signed in has no
 * setting to consult, so they get the public repository list, which needs no account.
 */
export function registerHome(web: Hono, rt: WebRuntime): void {
  const { deps, apiJson, viewer, avatarsFor } = rt;

  web.get("/", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/repositories", 303);

    const account = await deps.deps.store.users.get(login);
    const destination = account?.homeDestination ?? "home";
    return c.redirect(destination === "home" ? "/home" : `/${destination}`, 303);
  });

  web.get("/repositories", async (c) => {
    const login = await viewer(c);
    // A visitor sees the public repositories; a signed-in person sees what they may read.
    const [rows, versions] = await Promise.all([
      apiJson<RepoJson[]>(c, login ? "/user/repos?per_page=100" : "/repositories?per_page=100"),
      avatarsFor(c),
    ]);
    // The icon rides with the row rather than being fetched from the same page once per
    // row (0061, 0108): one read of the collection covers the whole list.
    const repos = (rows ?? []).map((repo) => {
      const avatar = versions.get(repo.full_name);
      return avatar ? { ...repo, avatar } : repo;
    });
    return c.render(<HomePage repos={repos} viewer={login} />, {
      title: "Repositories",
      viewer: login ? { login } : null,
    });
  });
}
