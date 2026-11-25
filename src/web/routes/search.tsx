import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { SearchPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerSearch(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer } = rt;
  web.get("/search", async (c) => {
    const login = await viewer(c);
    const query = (c.req.query("q") ?? "").trim();
    if (!query) {
      return c.render(<SearchPage query="" repos={[]} issues={[]} viewer={login} />, {
        title: "Search",
        viewer: login ? { login } : null,
      });
    }

    const repos =
      (
        await apiJson<{ items: RepoJson[] }>(
          c,
          `/search/repositories?q=${encodeURIComponent(query)}&per_page=50`,
        )
      )?.items ?? [];
    const issues =
      (
        await apiJson<{
          items: Array<{
            number: number;
            title: string;
            state: string;
            html_url: string;
            repository_url: string;
            user?: { login: string } | null;
            pull_request?: unknown;
          }>;
        }>(c, `/search/issues?q=${encodeURIComponent(query)}&per_page=50`)
      )?.items ?? [];
    const code =
      (
        await apiJson<{
          items: Array<{
            name: string;
            path: string;
            html_url: string;
            repository: { full_name: string };
            text_matches?: Array<{ fragment: string }>;
          }>;
        }>(c, `/search/code?q=${encodeURIComponent(query)}&per_page=50`)
      )?.items ?? [];

    return c.render(
      <SearchPage query={query} repos={repos} issues={issues} code={code} viewer={login} />,
      {
        title: `Search: ${query}`,
        viewer: login ? { login } : null,
      },
    );
  });
}
