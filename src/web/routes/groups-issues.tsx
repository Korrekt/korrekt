import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { GroupIssuesPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerGroupsIssues(web: Hono, rt: WebRuntime): void {
  const { apiJson, viewer, accessOf, isGroupAdminClaims, groupClaims, loadGroup } = rt;
  /**
   * The group-wide board. Each repository's own list is the source, filtered and merged
   * here: no second index, and the same rows the repository page shows.
   */
  web.get("/groups/:group/issues", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();

    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const repoFilter = c.req.query("repo");
    const assignee = c.req.query("assignee")?.trim().toLowerCase();
    const label = c.req.query("label")?.trim();

    const repos = (await apiJson<RepoJson[]>(c, `/users/${group}/repos?per_page=100`)) ?? [];
    const repoNames = repos.map((repo) => repo.full_name).sort();

    const rows: Array<{
      repo: string;
      number: number;
      title: string;
      state: string;
      labels: Array<{ name: string; color: string }>;
      user?: { login: string } | null;
      assignees: Array<{ login: string }>;
      milestone?: { title: string } | null;
      comments: number;
      updated_at: string;
    }> = [];

    for (const repo of repoNames) {
      if (repoFilter && repo !== repoFilter) continue;
      const issues =
        (await apiJson<
          Array<{
            number: number;
            title: string;
            state: string;
            labels: Array<{ name: string; color: string }>;
            user?: { login: string } | null;
            assignees?: Array<{ login: string }>;
            milestone?: { title: string } | null;
            comments: number;
            updated_at: string;
            pull_request?: unknown;
          }>
        >(c, `/repos/${repo}/issues?state=${state}&per_page=100`)) ?? [];

      for (const issue of issues) {
        // The REST issue list includes pull requests, exactly as GitHub's does.
        if (issue.pull_request) continue;
        if (assignee) {
          const names = (issue.assignees ?? []).map((entry) => entry.login.toLowerCase());
          if (assignee === "none" ? names.length > 0 : !names.includes(assignee)) continue;
        }
        if (label && !issue.labels.some((entry) => entry.name === label)) continue;
        rows.push({
          repo,
          number: issue.number,
          title: issue.title,
          state: issue.state,
          labels: issue.labels,
          user: issue.user ?? null,
          assignees: issue.assignees ?? [],
          milestone: issue.milestone ?? null,
          comments: issue.comments,
          updated_at: issue.updated_at,
        });
      }
    }

    rows.sort((left, right) => right.updated_at.localeCompare(left.updated_at));

    return c.render(
      <GroupIssuesPage
        group={{ login: group, name: org.name || group }}
        repos={repoNames}
        issues={rows}
        state={state}
        filters={{
          ...(repoFilter ? { repo: repoFilter } : {}),
          ...(assignee ? { assignee } : {}),
          ...(label ? { label } : {}),
        }}
        canWrite={isGroupAdminClaims(await accessOf(claims), group)}
        viewer={login}
      />,
      { title: `${org.name || group} issues`, viewer: login ? { login } : null },
    );
  });
}
