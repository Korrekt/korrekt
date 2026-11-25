import type { Stage19 } from "./chain";
import { CommitsConsolePage } from "../console";
import type { RepoJson, WebContext } from "./types";

export function commitsRuntime(rt: Stage19) {
  const { apiJson, viewer, fail, refAndPath } = rt;
  // A history is addressed by a ref and nothing else, so the whole remainder is the ref:
  // `commits/edit/octocat-1` names the branch, not the branch `edit` and a path.
  const showCommits = async (c: WebContext) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const { ref } = await refAndPath(c, key, "commits");
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // `undefined` is the API saying the ref does not exist, which is not an empty
    // history: an empty list would be a 200 that claims a branch nobody has.
    const commits = await apiJson<
      Array<{
        sha: string;
        commit: {
          message: string;
          author: { name: string; date: string };
          verification?: { verified: boolean; reason: string; signature: string | null };
        };
      }>
    >(c, `/repos/${key}/commits?sha=${encodeURIComponent(ref)}&per_page=50`);
    if (!commits) {
      return fail(c, 404, "No such branch, tag or commit.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    return c.render(
      <CommitsConsolePage
        repo={repo}
        ref={ref}
        commits={commits.map((commit) => ({
          sha: commit.sha,
          message: commit.commit.message,
          author: commit.commit.author.name,
          date: commit.commit.author.date,
          // Only a commit that carries a signature gets a badge: "unsigned" is the
          // default and not a finding, and a check that could not run says nothing.
          ...(commit.commit.verification?.signature
            ? { signature: { verified: commit.commit.verification.verified, login: null } }
            : {}),
        }))}
      />,
      {
        title: `Commits on ${ref}`,
        viewer: login ? { login } : null,
        console: true,
      },
    );
  };

  return { showCommits };
}

export type CommitsRuntime = ReturnType<typeof commitsRuntime>;
