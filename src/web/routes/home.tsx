import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { HomePage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerHome(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer } = rt;
  web.get("/", async (c) => {
    const login = await viewer(c);
    // A visitor sees the public repositories; a signed-in person sees what they may read.
    const repos =
      (await apiJson<RepoJson[]>(
        c,
        login ? "/user/repos?per_page=100" : "/repositories?per_page=100",
      )) ?? [];
    return c.render(<HomePage repos={repos} viewer={login} />, {
      title: "Repositories",
      viewer: login ? { login } : null,
    });
  });
}
