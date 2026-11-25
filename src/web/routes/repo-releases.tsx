import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { NewReleasePage, ReleasesPage } from "../pages";
import type { ReleaseJson, RepoJson } from "../runtime/types";

export function registerRepoReleases(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, fail } = rt;
  web.get("/:owner/:repo/releases", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const releases = (await apiJson<ReleaseJson[]>(c, `/repos/${key}/releases?per_page=100`)) ?? [];
    return c.render(<ReleasesPage repo={repo} releases={releases} />, {
      title: "Releases",
      viewer: login ? { login } : null,
    });
  });

  web.get("/:owner/:repo/releases/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    return c.render(<NewReleasePage repo={repo} />, {
      title: "New release",
      viewer: { login },
    });
  });

  web.post("/:owner/:repo/releases", async (c) => {
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/releases`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        tag_name: String(form.tag_name ?? ""),
        target_commitish: String(form.target_commitish ?? ""),
        name: String(form.name ?? ""),
        body: String(form.body ?? ""),
        draft: form.draft === "1",
        prerelease: form.prerelease === "1",
      }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not create the release.", {
        title: "New release",
        viewer: null,
      });
    }
    return c.redirect(`/${key}/releases`, 303);
  });

  web.get("/:owner/:repo/releases/tag/:tag", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const release = await apiJson<ReleaseJson>(
      c,
      `/repos/${key}/releases/tags/${encodeURIComponent(c.req.param("tag"))}`,
    );
    if (!repo || !release) {
      return fail(c, 404, "Release not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }
    return c.render(<ReleasesPage repo={repo} releases={[release]} />, {
      title: release.name || release.tag_name,
      viewer: login ? { login } : null,
    });
  });
}
