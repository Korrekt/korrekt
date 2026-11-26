import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { issueWatermark, registerIssueLive } from "../live";
import { IssueConsolePage, consoleView } from "../console";
import type { AttachmentRow, DependencyRow, ThreadComment } from "../console";
import type { BoardColumn, BoardProject, IssueSummary, SubtaskSummary } from "../pages";
import type { IssueSummaryJson } from "../runtime/types";

export function registerRepoIssues(web: Hono, rt: WebRuntime): void {
  // The console watches this repository's issues for another writer's change (0096). It
  // is mounted with the page that draws it, so the feed exists exactly where the console
  // does.
  registerIssueLive(web, rt);

  const {
    apiAnswer,
    apiJson,
    recordLinks,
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
    // body — so reading the record twice would only cost a second pass over the labels,
    // comments and people in the store.
    const wanted = Number(c.req.query("selected"));
    const number = Number.isFinite(wanted) && wanted > 0 ? wanted : issues[0]?.number;
    let selected: (IssueSummary & { body?: string }) | null =
      issues.find((issue) => issue.number === number) ?? null;
    let recordFailure: { message?: string } | undefined;
    // The list row is the record, body included, so the common case costs one read. Only
    // when the list did not yield the row is the record asked for by number — that is
    // what keeps a failed list from blanking the pane it can still fill.
    if (!selected && number) {
      const answer = await apiAnswer<IssueSummary & { body: string }>(
        c,
        `/repos/${key}/issues/${number}`,
      );
      if (answer.ok) selected = answer.data;
      else if (answer.status >= 500) recordFailure = { message: answer.message };
    }

    // The address named a record and there is none: an unknown number is a 404, not a
    // console that says "nothing selected" under a URL that claims a selection.
    if (Number.isFinite(wanted) && wanted > 0 && !selected && !recordFailure) {
      return fail(c, 404, `Issue #${wanted} does not exist in ${key}.`, {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // The conversation belongs to the record the pane already selected, so it is read with
    // that record and never for the whole list: one extra call, and only when there is a
    // record to read it for. A failed read leaves the record readable and says so.
    let comments: ThreadComment[] = [];
    let commentsFailure: { message?: string } | undefined;
    if (selected) {
      const answer = await apiAnswer<
        Array<{ id: number; body: string; created_at: string; user?: { login: string } | null }>
      >(c, `/repos/${key}/issues/${selected.number}/comments?per_page=100`);
      if (answer.ok) comments = answer.data;
      else if (answer.status >= 500) commentsFailure = { message: answer.message };
    }

    // References are recorded with the text that made them (0071), so this is a lookup,
    // not a read of every body. It is asked for only when a record is selected.
    if (selected) {
      // One read for the selected record only: the list rows carry no reactions, because
      // a page of them would be a pass over every reaction in the repository (0081).
      const listed = await apiJson<Array<{ content: string }>>(
        c,
        `/repos/${key}/issues/${selected.number}/reactions`,
      );
      if (listed) {
        const counts = { total_count: listed.length } as {
          total_count: number;
          [content: string]: number;
        };
        for (const row of listed) counts[row.content] = (counts[row.content] ?? 0) + 1;
        selected = { ...selected, reactions: counts };
      }
    }

    // The selected record's direct subtasks (0093): one read of the relation rows, which
    // is what lets the pane say "1 of 2" without reading every issue in the repository.
    if (selected) {
      const subtasks = await apiJson<SubtaskSummary[]>(
        c,
        `/repos/${key}/issues/${selected.number}/subtasks`,
      );
      if (subtasks) selected = { ...selected, subtasks };
    }

    // What the selected issue waits for, and what waits for it (0082). One read for the
    // selected record; the list rows carry no dependency facts.
    const dependencies = selected
      ? await apiJson<{ blocked_by: DependencyRow[]; blocking: DependencyRow[] }>(
          c,
          `/repos/${key}/issues/${selected.number}/dependencies`,
        )
      : undefined;

    const linked = selected ? await recordLinks(c, key, selected.number) : { links: [] };

    // Files on the selected issue (0095). One read, for that record alone: a list row
    // carries no ledger, so a page of issues does not pay for every attachment in it.
    const attachments = selected
      ? await apiJson<AttachmentRow[]>(c, `/repos/${key}/issues/${selected.number}/attachments`)
      : undefined;

    // The pane's label and assignee pickers set the complete set, so they open with the
    // repository's own lists. A reader who cannot write is offered no picker, and is not
    // charged the two reads that would fill one.
    const labels = canWrite
      ? ((await apiJson<Array<{ name: string; color: string }>>(
          c,
          `/repos/${key}/labels?per_page=100`,
        )) ?? [])
      : [];
    const assignees = canWrite
      ? ((await apiJson<Array<{ login: string }>>(c, `/repos/${key}/assignees?per_page=100`)) ?? [])
      : [];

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
        reading={Number.isFinite(wanted) && wanted > 0}
        counts={counts}
        limit={limit}
        moreHref={loadMoreHref(c, limit, issues.length)}
        canWrite={canWrite}
        viewer={login}
        comments={comments}
        commentsFailure={commentsFailure}
        href={selfUrl(c)}
        recordsFailure={recordsFailure}
        recordFailure={recordFailure}
        labels={labels}
        assignees={assignees}
        links={linked.links}
        linksFailure={linked.failure}
        watermark={await issueWatermark(rt, key)}
        {...(dependencies ? { dependencies } : {})}
        {...(attachments ? { attachments } : {})}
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
