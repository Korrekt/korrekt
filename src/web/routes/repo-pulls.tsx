import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { repositoryWatermark } from "../live";
import { pullGate } from "./repo-pulls-detail";
import { PullConsolePage } from "../console";
import type { DependencyRow, PullRow, ThreadItem } from "../console";
import type { RepoJson } from "../runtime/types";

export function registerRepoPulls(web: Hono, rt: WebRuntime): void {
  const {
    apiAnswer,
    apiJson,
    recordLinks,
    viewer,
    selfUrl,
    listLimit,
    loadMoreHref,
    fail,
    reviewBadge,
  } = rt;
  web.get("/:owner/:repo/pulls", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();

    const state = c.req.query("state") === "closed" ? "closed" : "open";
    // Read both states: the rail and the tabs count them side by side.
    const pullsAnswer = await apiAnswer<
      Array<{
        number: number;
        title: string;
        state: string;
        draft: boolean;
        merged?: boolean;
        user?: { login: string } | null;
        head: { ref: string; sha: string };
        base: { ref: string; sha: string };
        created_at: string;
        updated_at: string;
      }>
    >(c, `/repos/${key}/pulls?state=all&per_page=100`);
    // A merged pull arrives as `state: "closed"` with `merged: true`. The one rendering
    // has a word of its own for that, so the list, the tab counts and the record pane all
    // read it as merged rather than as an ordinary close.
    const allPulls = (pullsAnswer.ok ? pullsAnswer.data : []).map((pull) =>
      pull.merged === true ? { ...pull, state: "merged" } : pull,
    );
    const pulls = allPulls.filter((pull) =>
      state === "closed" ? pull.state !== "open" : pull.state === "open",
    );
    const counts = {
      open: allPulls.filter((pull) => pull.state === "open").length,
      closed: allPulls.filter((pull) => pull.state !== "open").length,
    };
    const recordsFailure =
      !pullsAnswer.ok && pullsAnswer.status >= 500 ? { message: pullsAnswer.message } : undefined;

    const wanted = Number(c.req.query("selected"));
    const number = Number.isFinite(wanted) && wanted > 0 ? wanted : pulls[0]?.number;
    let selected: PullRow | null = pulls.find((pull) => pull.number === number) ?? null;
    let recordFailure: { message?: string } | undefined;
    let filesFailure: { message?: string } | undefined;
    if (number) {
      // The detail and its totals are separate reads with nothing in common; one round
      // trip instead of two.
      const [detail, files] = await Promise.all([
        apiAnswer<PullRow>(c, `/repos/${key}/pulls/${number}`),
        apiAnswer<Array<{ additions: number; deletions: number }>>(
          c,
          `/repos/${key}/pulls/${number}/files`,
        ),
      ]);
      if (detail.ok) {
        selected = detail.data.merged === true ? { ...detail.data, state: "merged" } : detail.data;
        // The detail endpoint has no totals; the file list does, so sum it once.
        if (files.ok) {
          selected = {
            ...selected,
            additions: files.data.reduce((sum, file) => sum + file.additions, 0),
            deletions: files.data.reduce((sum, file) => sum + file.deletions, 0),
            changed_files: files.data.length,
          };
        } else if (files.status >= 500) {
          // The pull itself was read; only its diff totals were not. The pane says so
          // rather than reporting the file count as zero.
          filesFailure = { message: files.message };
        }
        // A 4xx from the file list keeps its old meaning: no totals, shown as zero.
      } else if (detail.status >= 500) {
        recordFailure = { message: detail.message };
      }
      // A 4xx from the detail read keeps the row from the list, as it always did.
    }

    // The address named a pull and there is none: 404 rather than a console whose URL
    // claims a selection its pane does not show.
    if (Number.isFinite(wanted) && wanted > 0 && !selected && !recordFailure) {
      return fail(c, 404, `Pull request #${wanted} does not exist in ${key}.`, {
        title: "Not found",
        viewer: login ? { login } : null,
      });
    }

    // A pull's conversation is two reads — the verdicts and the line comments — because
    // the API keeps them apart; both are asked for only when a record is selected.
    let thread: ThreadItem[] = [];
    let threadFailure: { message?: string } | undefined;
    let holds: Array<{ id: number; login: string }> = [];
    if (selected) {
      const [reviews, comments] = await Promise.all([
        apiAnswer<
          Array<{
            id: number;
            body: string;
            state: string;
            submitted_at: string;
            user?: { login: string } | null;
          }>
        >(c, `/repos/${key}/pulls/${selected.number}/reviews`),
        apiAnswer<
          Array<{
            body: string;
            path: string;
            line?: number;
            created_at: string;
            user?: { login: string } | null;
          }>
        >(c, `/repos/${key}/pulls/${selected.number}/comments`),
      ]);
      if (reviews.ok) {
        thread = thread.concat(
          reviews.data.map((review) => ({
            login: review.user?.login ?? "unknown",
            when: review.submitted_at,
            body: review.body,
            badge: reviewBadge(review.state),
          })),
        );
        // 0076: a reviewer's newest decisive review is their verdict, and a dismissal ends
        // it. The API lists reviews oldest first and answers a dismissed one as DISMISSED,
        // so the last write per login wins and an earlier approval does not come back.
        const latest = new Map<string, (typeof reviews.data)[number]>();
        for (const review of reviews.data) {
          if (review.state === "COMMENTED") continue;
          latest.set(review.user?.login ?? "unknown", review);
        }
        holds = [...latest.values()]
          .filter((review) => review.state === "CHANGES_REQUESTED")
          .map((review) => ({ id: review.id, login: review.user?.login ?? "unknown" }));
      }
      if (comments.ok) {
        thread = thread.concat(
          comments.data.map((comment) => ({
            login: comment.user?.login ?? "unknown",
            when: comment.created_at,
            body: comment.body,
            ...(comment.path
              ? { path: `${comment.path}${comment.line ? `:${comment.line}` : ""}` }
              : {}),
          })),
        );
      }
      // One answer for the pane: a review read that failed and a comment read that worked
      // still leaves the conversation incomplete, and the pane says which half it has.
      if (!reviews.ok && reviews.status >= 500) threadFailure = { message: reviews.message };
      else if (!comments.ok && comments.status >= 500)
        threadFailure = { message: comments.message };
      thread = thread
        .filter((item) => item.body.trim().length > 0 || item.badge !== undefined)
        .sort((left, right) => left.when.localeCompare(right.when));
    }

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

    // What the selected issue waits for, and what waits for it (0082). One read for the
    // selected record; the list rows carry no dependency facts.
    const dependencies = selected
      ? await apiJson<{ blocked_by: DependencyRow[]; blocking: DependencyRow[] }>(
          c,
          `/repos/${key}/issues/${selected.number}/dependencies`,
        )
      : undefined;

    const linked = selected ? await recordLinks(c, key, selected.number) : { links: [] };

    const gate = await pullGate(rt, c, { key, login, repo, selected });
    const limit = listLimit(c, pulls.length);

    return c.render(
      <PullConsolePage
        repo={repo}
        pulls={pulls}
        state={state}
        selected={selected}
        reading={Number.isFinite(wanted) && wanted > 0}
        counts={counts}
        limit={limit}
        moreHref={loadMoreHref(c, limit, pulls.length)}
        canWrite={gate.canWrite}
        viewer={login}
        thread={thread}
        threadFailure={threadFailure}
        href={selfUrl(c)}
        recordsFailure={recordsFailure}
        recordFailure={recordFailure}
        filesFailure={filesFailure}
        mergeable={gate.mergeable}
        mergeMessage={gate.mergeMessage}
        requirements={gate.requirements}
        proposal={gate.proposal}
        teams={gate.teams}
        checks={gate.checks}
        queue={gate.queue}
        capacities={gate.capacities}
        holds={holds}
        canDismiss={gate.canWrite}
        links={linked.links}
        linksFailure={linked.failure}
        watermark={await repositoryWatermark(rt, key)}
      />,
      { title: "Pull requests", viewer: login ? { login } : null, console: true },
    );
  });
}
