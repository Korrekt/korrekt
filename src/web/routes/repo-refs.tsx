import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { ComparePage, RefsPage, refPath } from "../pages";
import type { ProposalsJson, RefJson, RepoJson } from "../runtime/types";

export function registerRepoRefs(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, fail, showNewRef, createRef, showDeleteRef, deleteRef } = rt;
  web.get("/:owner/:repo/branches", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const branches = (await apiJson<RefJson[]>(c, `/repos/${key}/branches`)) ?? [];
    // 0050: a proposal is an ordinary branch, so the list has to say which refs belong to
    // a contributor's proposal rather than letting them read as team branches.
    const proposals = (await apiJson<ProposalsJson>(c, `/repos/${key}/proposals`))?.proposals ?? [];

    if (!repo) return c.notFound();
    return c.render(
      <RefsPage
        repo={repo}
        kind="branch"
        canWrite={repo.permissions?.push === true}
        refs={branches.map((branch) => {
          const proposal = proposals.find((candidate) => candidate.branch === branch.name);
          return {
            name: branch.name,
            sha: branch.commit.sha,
            isDefault: branch.name === repo.default_branch,
            protected: branch.protected === true,
            ...(branch.name.startsWith("pr/")
              ? {
                  proposal: {
                    number: proposal?.number ?? 0,
                    owner: proposal?.owner ?? branch.name.split("/")[1] ?? "unknown",
                    draft: proposal?.draft ?? true,
                  },
                }
              : {}),
          };
        })}
      />,
      { title: "Branches", viewer: login ? { login } : null },
    );
  });

  web.get("/:owner/:repo/tags", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    const tags = (await apiJson<RefJson[]>(c, `/repos/${key}/tags`)) ?? [];

    if (!repo) return c.notFound();
    return c.render(
      <RefsPage
        repo={repo}
        kind="tag"
        canWrite={repo.permissions?.push === true}
        refs={tags.map((tag) => ({
          name: tag.name,
          sha: tag.commit.sha,
        }))}
      />,
      { title: "Tags", viewer: login ? { login } : null },
    );
  });

  for (const kind of ["branch", "tag"] as const) {
    const area = kind === "branch" ? "branches" : "tags";
    web.get(`/:owner/:repo/${area}/new`, showNewRef(kind));
    web.post(`/:owner/:repo/${area}/new`, createRef(kind));
    web.get(`/:owner/:repo/${area}/*`, showDeleteRef(kind));
    web.post(`/:owner/:repo/${area}/*`, deleteRef(kind));
  }

  /**
   * GitHub's bare `/compare` is a ref picker, not a 404. The base defaults to the default
   * branch; the picker posts back here and a chosen head redirects to the `base...head`
   * view, so one URL shape is the one to bookmark.
   */
  web.get("/:owner/:repo/compare", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const base = c.req.query("base")?.trim() || repo.default_branch || "main";
    const head = c.req.query("head")?.trim() ?? "";
    if (head) {
      return c.redirect(`/${key}/compare/${refPath(base)}...${refPath(head)}`, 303);
    }

    const branches = (await apiJson<Array<{ name: string }>>(c, `/repos/${key}/branches`)) ?? [];
    return c.render(
      <ComparePage
        repo={repo}
        base={base}
        head=""
        status="pick"
        ahead={0}
        commits={[]}
        files={[]}
        canWrite={repo.permissions?.push === true}
        branches={branches}
      />,
      { title: `Compare ${base}`, viewer: login ? { login } : null },
    );
  });

  /**
   * `base...head`, read through `/repos/:key/compare` — the same resource `gh` uses, so
   * the browser and the CLI cannot disagree about what differs between two refs.
   */
  web.get("/:owner/:repo/compare/*", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) {
      return fail(c, 404, "Repository not found.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const marker = `/${c.req.param("owner")}/${c.req.param("repo")}/compare/`;
    const index = c.req.path.indexOf(marker);
    const spec = (
      index === -1
        ? ""
        : c.req.path
            .slice(index + marker.length)
            .split("/")
            .map((part) => decodeURIComponent(part))
            .join("/")
    ).replace(/\.(diff|patch)$/, "");
    const [base, head] = spec.split("...");
    if (!base || !head) {
      return fail(c, 404, "A comparison needs two refs: base...head.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    const comparison = await apiJson<{
      status: string;
      ahead_by: number;
      total_commits: number;
      commits: Array<{
        sha: string;
        commit: { message: string; author: { name: string; date: string } };
      }>;
      files: Array<{ filename: string; status: string }>;
    }>(c, `/repos/${key}/compare/${spec}`);
    if (!comparison) {
      return fail(c, 404, "Could not compare those refs.", {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The patch, read from the endpoint `gh` already uses (`.diff`), so the compare page
    // and the commit page cannot disagree about how a change is drawn. A failed read is
    // an empty patch the page names rather than a page that quietly loses the diff.
    const diffResponse = await apiCall(c, `/repos/${key}/compare/${spec}.diff`);
    const diff = diffResponse.ok ? await diffResponse.text() : "";

    return c.render(
      <ComparePage
        repo={repo}
        base={base}
        head={head}
        status={comparison.status}
        ahead={comparison.ahead_by ?? comparison.total_commits ?? 0}
        commits={comparison.commits ?? []}
        files={comparison.files ?? []}
        diff={diff}
        canWrite={repo.permissions?.push === true}
      />,
      {
        title: `${base}...${head}`,
        viewer: login ? { login } : null,
      },
    );
  });
}
