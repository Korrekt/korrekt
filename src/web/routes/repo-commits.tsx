import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { CommitConsolePage } from "../console";
import type { RepoJson } from "../runtime/types";

export function registerRepoCommits(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, fail, showCommits } = rt;
  web.get("/:owner/:repo/commits/:ref", showCommits);
  web.get("/:owner/:repo/commits/*", showCommits);

  web.get("/:owner/:repo/commit/:sha", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const sha = c.req.param("sha");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const commit = await apiJson<{
      sha: string;
      commit: {
        message: string;
        author: { name: string; email: string; date: string };
        verification?: { verified: boolean; reason: string; signature: string | null };
      };
      files?: Array<{ filename: string; status: string; additions: number; deletions: number }>;
    }>(c, `/repos/${key}/commits/${sha}`);

    if (!repo || !commit) {
      return fail(c, 404, "Commit not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const diffResponse = await apiCall(c, `/repos/${key}/commits/${sha}.diff`);
    const diff = diffResponse.ok ? await diffResponse.text() : "";
    return c.render(
      <CommitConsolePage
        repo={repo}
        sha={commit.sha}
        message={commit.commit.message}
        author={commit.commit.author.name}
        date={commit.commit.author.date}
        files={commit.files ?? []}
        diff={diff}
        {...(commit.commit.verification?.signature
          ? { signature: { verified: commit.commit.verification.verified, login: null } }
          : {})}
      />,
      {
        title: commit.sha.slice(0, 7),
        viewer: login ? { login } : null,
        console: true,
      },
    );
  });
}
