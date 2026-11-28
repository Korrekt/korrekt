import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { repositoryWatermark } from "../live";
import { IssueConsolePage, consoleView } from "../console";
import type { BoardColumn, BoardProject, IssueSummary } from "../pages";
import type { IssuePaneRead } from "../runtime/issue-pane";
import type { IssueSummaryJson } from "../runtime/types";

export function registerRepoIssues(web: Hono, rt: WebRuntime): void {
  const {
    apiAnswer,
    apiJson,
    readIssuePane,
    viewer,
    selfUrl,
    listLimit,
    loadMoreHref,
    fail,
    issueRepo,
  } = rt;
  web.get("/:owner/:repo/issues", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();

    const state = c.req.query("state") === "closed" ? "closed" : "open";
    // A view is a URL (0097): anything this console does not draw is the list.
    const view = consoleView(c.req.query("view"));
    const wantedBoard = c.req.query("board")?.trim() || undefined;
    const filters = {
      label: c.req.query("labels")?.trim() || undefined,
      assignee: c.req.query("assignee")?.trim() || undefined,
      creator: c.req.query("creator")?.trim() || undefined,
      milestone: c.req.query("milestone")?.trim() || undefined,
      sort: c.req.query("sort")?.trim() || undefined,
    };
    // The console counts both states in its rail, so read the whole set and split it
    // here. A `state=` query would make the closed count a confident zero.
    const query = new URLSearchParams({ state: "all", per_page: "100" });
    if (filters.label) query.set("labels", filters.label);
    if (filters.assignee) query.set("assignee", filters.assignee);
    if (filters.creator) query.set("creator", filters.creator);
    if (filters.milestone) query.set("milestone", filters.milestone);
    if (filters.sort) query.set("sort", filters.sort);

    // A 4xx keeps its old meaning here: an optional list the caller may not see is an
    // empty list. Only a 5xx means nothing was learned, and the console says so.
    const issuesAnswer = await apiAnswer<IssueSummaryJson[]>(
      c,
      `/repos/${key}/issues?${query.toString()}`,
    );
    const allIssues = issuesAnswer.ok ? issuesAnswer.data : [];
    const issues = allIssues.filter((issue) => issue.state === state);
    const counts = {
      open: allIssues.filter((issue) => issue.state === "open").length,
      closed: allIssues.filter((issue) => issue.state === "closed").length,
    };
    const recordsFailure =
      !issuesAnswer.ok && issuesAnswer.status >= 500
        ? { message: issuesAnswer.message }
        : undefined;

    const canWrite = repo.permissions?.push === true;
    // Selection names which record the console shows, not how the page is drawn. The row
    // is the same document the detail route serves — the list serializer includes the
    // body — so `readIssuePane` is handed it and only asks the record route when the list
    // did not yield it. The pane itself is read by the function both consoles share (0112).
    const wanted = Number(c.req.query("selected"));
    const number = Number.isFinite(wanted) && wanted > 0 ? wanted : issues[0]?.number;
    const reading = Number.isFinite(wanted) && wanted > 0;
    const pane: IssuePaneRead = number
      ? await readIssuePane(c, key, number, {
          row: issues.find((issue) => issue.number === number) ?? null,
          canWrite,
        })
      : { selected: null, comments: [], links: [], labels: [], assignees: [] };
    const selected = pane.selected;

    // The address named a record and there is none: an unknown number is a 404, not a
    // console that says "nothing selected" under a URL that claims a selection.
    if (reading && !selected && !pane.recordFailure) {
      return fail(c, 404, `Issue #${wanted} does not exist in ${key}.`, {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The board is the board's own records over these rows (0085, 0088), read only when
    // the view asks. An absent board — no project, a refusal, an outage — is "no board",
    // not a page failure: the console still draws its rail, bar, pane and foot.
    let boardData: { project: BoardProject; columns: BoardColumn[] } | undefined;
    if (view === "board") {
      const projects = await apiAnswer<BoardProject[]>(c, `/repos/${key}/projects`);
      const chosen = projects.ok
        ? ((wantedBoard
            ? projects.data.find((project) => String(project.id) === wantedBoard)
            : undefined) ?? projects.data.find((project) => project.state === "open"))
        : undefined;
      if (chosen) {
        const answer = await apiAnswer<{ project: BoardProject; columns: BoardColumn[] }>(
          c,
          `/repos/${key}/projects/${chosen.id}/board`,
        );
        if (answer.ok) boardData = answer.data;
      }
    }

    const limit = listLimit(c, issues.length);

    return c.render(
      <IssueConsolePage
        repo={repo}
        issues={issues}
        state={state}
        label={filters.label}
        assignee={filters.assignee}
        selected={selected}
        reading={reading}
        counts={counts}
        limit={limit}
        moreHref={loadMoreHref(c, limit, issues.length)}
        canWrite={canWrite}
        viewer={login}
        comments={pane.comments}
        commentsFailure={pane.commentsFailure}
        href={selfUrl(c)}
        recordsFailure={recordsFailure}
        recordFailure={pane.recordFailure}
        labels={pane.labels}
        assignees={pane.assignees}
        links={pane.links}
        linksFailure={pane.linksFailure}
        watermark={await repositoryWatermark(rt, key)}
        {...(pane.dependencies ? { dependencies: pane.dependencies } : {})}
        {...(pane.attachments ? { attachments: pane.attachments } : {})}
        view={view}
        {...(wantedBoard ? { board: wantedBoard } : {})}
        {...(boardData ? { boardData } : {})}
        today={new Date(rt.deps.now() * 1000).toISOString().slice(0, 10)}
        {...(filters.milestone ? { milestone: filters.milestone } : {})}
        {...(filters.sort ? { sort: filters.sort } : {})}
      />,
      { title: "Issues", viewer: login ? { login } : null, console: true },
    );
  });
}
