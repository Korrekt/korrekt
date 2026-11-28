import type { Hono } from "hono";
import {
  compareSubjects,
  matchesSearchQuery,
  parseSearchQuery,
  type SearchQuery,
  type SearchSubject,
} from "../../lib/search-query";
import { mentionsOf } from "../../policy/mentions";
import { CrossIssueConsolePage, consoleView } from "../console";
import type { ConsoleViewLink, ScopeCount } from "../console";
import type { IssueSummary } from "../pages";
import type { IssuePaneRead } from "../runtime/issue-pane";
import type { RepoJson } from "../runtime/types";
import type { WebRuntime } from "../runtime/chain";

/**
 * `/issues` is the console over every repository the reader can read (0112).
 *
 * The list is a projection: the repositories come from `/user/repos`, which is where access
 * is decided once (0073), and each one's issues are read from the store the way the
 * dashboard read them. Nothing is indexed for this page — a global index of "everything you
 * can see" would be a second answer to a question access already answers per repository —
 * so the page **caps what it draws**: one API page of repositories, and `?limit=` rows of
 * the list (0062). A cap is honest because the footer states it and the filter box can name
 * any repository the cap left out; an index would be the second source of truth 0112
 * refuses.
 */

/** One API page. Reading more repositories than this is a job for the filter, not a scroll. */
const REPOSITORY_CAP = 100;

/** The arrangements this page offers. The board joins them with 0113. */
const VIEWS: ConsoleViewLink[] = [
  { id: "backlog", label: "Backlog" },
  { id: "issues", label: "Issues" },
  { id: "gantt", label: "Gantt" },
];

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const day = (seconds?: number) =>
  seconds === undefined ? null : new Date(seconds * 1000).toISOString().slice(0, 10);

interface Entry {
  row: IssueSummary;
  subject: SearchSubject;
}

/** How many rows a facet names, most-used first: the rail's own count. */
function tally<T>(rows: T[], key: (row: T) => string | undefined): ScopeCount[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const value = key(row);
    if (value) totals.set(value, (totals.get(value) ?? 0) + 1);
  }
  return [...totals.entries()]
    .map(([name, count]) => ({ key: name, count }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
}

/** Whether a list of logins names this person, which is how the three "mine" counts read. */
const includesPerson = (logins: string[] | undefined, login: string) =>
  (logins ?? []).some((candidate) => candidate.toLowerCase() === login.toLowerCase());

export function registerCrossIssues(web: Hono, rt: WebRuntime): void {
  const { deps, apiJson, viewer, selfUrl, listLimit, loadMoreHref, issueRepo, readIssuePane } = rt;

  /** One repository's issues, as rows and as the subjects the query reads. */
  async function readRepo(key: string, wantsComments: boolean): Promise<Entry[]> {
    const store = deps.deps.store;
    const meta = await store.repositories.get(key);
    const repo = store.repo(key);
    const colors = new Map((await repo.labels.list()).map((label) => [label.name, label.color]));
    const milestones = new Map(
      (await repo.milestones.list()).map((milestone) => [milestone.number, milestone]),
    );
    const comments = new Map<number, string[]>();
    if (wantsComments) {
      for (const comment of await repo.comments.list()) {
        if (comment.subjectType !== "issue") continue;
        const bodies = comments.get(comment.subjectNumber) ?? [];
        bodies.push(comment.body);
        comments.set(comment.subjectNumber, bodies);
      }
    }

    return (await repo.issues.list()).map((issue) => {
      const texts = comments.get(issue.number) ?? [];
      const milestone = issue.milestone === undefined ? undefined : milestones.get(issue.milestone);
      const subject: SearchSubject = {
        kind: "issue",
        repo: key,
        title: issue.title,
        body: issue.body,
        comments: texts,
        state: issue.state,
        author: issue.author.login,
        assignees: issue.assignees,
        labels: issue.labels,
        milestone: milestone?.title ?? "",
        milestoneNumber: issue.milestone ?? 0,
        mentions: texts.flatMap((body) => mentionsOf(body)),
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        commentCount: issue.commentCount,
        archived: meta?.archived ?? false,
        topics: meta?.topics ?? [],
      };
      const row: IssueSummary = {
        repo: key,
        number: issue.number,
        title: issue.title,
        state: issue.state,
        user: { login: issue.author.login },
        labels: issue.labels.map((name) => ({ name, color: colors.get(name) ?? "888888" })),
        assignees: issue.assignees.map((login) => ({ login })),
        milestone: milestone
          ? { number: milestone.number, title: milestone.title, due_on: day(milestone.dueOn) }
          : null,
        comments: issue.commentCount,
        updated_at: iso(issue.updatedAt),
        priority: issue.priority ?? null,
        start_on: day(issue.startOn),
        due_on: day(issue.dueOn),
      };
      return { row, subject };
    });
  }

  web.get("/issues", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const raw = c.req.query("q") ?? "";
    // An address that names an arrangement this page does not offer draws the list.
    const namedView = consoleView(c.req.query("view"));
    const view = VIEWS.some((offered) => offered.id === namedView) ? namedView : "issues";

    const parsed = parseSearchQuery(raw);
    const hasState = parsed.clauses.some(
      (clause) => clause.qualifier === "is" || clause.qualifier === "state",
    );
    // "Open unless the query says otherwise" is this page's default, not a clause the
    // reader typed: the rail's "Any state" clears the clause rather than adding one.
    const matching: SearchQuery = hasState
      ? parsed
      : {
          ...parsed,
          clauses: [...parsed.clauses, { qualifier: "is", value: "open", negated: false }],
        };
    // The rail counts both states (0097), so its numbers are taken over the same rows with
    // the state clause removed.
    const anyState: SearchQuery = {
      ...parsed,
      clauses: parsed.clauses.filter(
        (clause) => clause.qualifier !== "is" && clause.qualifier !== "state",
      ),
    };
    // Bodies and comments are only read when the query can ask about them: a page with no
    // free text and no `mentions:` saves one pass over every comment in every repository.
    const wantsComments =
      parsed.terms.length > 0 || parsed.clauses.some((clause) => clause.qualifier === "mentions");

    const repositories =
      (await apiJson<RepoJson[]>(c, `/user/repos?per_page=${REPOSITORY_CAP}`)) ?? [];

    const entries: Entry[] = [];
    for (const repository of repositories) {
      entries.push(...(await readRepo(repository.full_name, wantsComments)));
    }

    const kept = entries.filter((entry) =>
      matchesSearchQuery(matching, entry.subject, { viewer: login }),
    );
    const counted = entries.filter((entry) =>
      matchesSearchQuery(anyState, entry.subject, { viewer: login }),
    );
    kept.sort((left, right) => compareSubjects(matching, left.subject, right.subject));

    const issues = kept.map((entry) => entry.row);
    const counts = {
      open: counted.filter((entry) => entry.subject.state === "open").length,
      closed: counted.filter((entry) => entry.subject.state !== "open").length,
    };
    const repos = tally(counted, (entry) => entry.row.repo);
    const topics = tally(
      counted.flatMap((entry) => (entry.subject.topics ?? []).map((topic) => ({ topic }))),
      (entry) => entry.topic,
    );
    const mine = {
      assigned: kept.filter((entry) => includesPerson(entry.subject.assignees, login)).length,
      created: kept.filter((entry) => includesPerson([entry.subject.author ?? ""], login)).length,
      mentioned: kept.filter((entry) => includesPerson(entry.subject.mentions, login)).length,
    };

    // The selection names its repository, because two repositories number their issues
    // independently: `?selected=owner/name#12`. The short form is a repository console's,
    // where the repository is the page; here it would be ambiguous, so it selects nothing.
    // A number this page cannot resolve leaves the console unselected rather than failing
    // it: one stale link among rows from a hundred repositories is not a broken page.
    const choice = /^([^#\s]+)#(\d+)$/.exec(c.req.query("selected")?.trim() ?? "");
    // A repository this reader cannot read is not in `/user/repos` and has no selection —
    // the address is not an oracle for what exists.
    const key =
      choice && repositories.some((repo) => repo.full_name === choice[1]) ? choice[1] : undefined;
    let pane: IssuePaneRead | undefined;
    let selectedRepo: Awaited<ReturnType<typeof issueRepo>> | undefined;
    if (key && choice) {
      // The record is read through the repository document and the issue route, exactly as
      // the repository console reads it, so access is decided once and the pane's write
      // permission is the repository's own answer.
      selectedRepo = await issueRepo(c, key);
      if (selectedRepo) {
        pane = await readIssuePane(c, key, Number(choice[2]), {
          canWrite: selectedRepo.permissions?.push === true,
        });
      }
    }

    // The record route does not repeat which repository it belongs to — the address said
    // it — but the list's rows do, and the comparison that marks the selected row needs it.
    const selected = pane?.selected && key ? { ...pane.selected, repo: key } : null;

    const limit = listLimit(c, issues.length);
    return c.render(
      <CrossIssueConsolePage
        viewer={login}
        issues={issues}
        facetIssues={counted.map((entry) => entry.row)}
        counts={counts}
        raw={raw}
        views={VIEWS}
        view={view}
        limit={limit}
        moreHref={loadMoreHref(c, limit, issues.length)}
        reading={Boolean(choice && key)}
        selected={selected}
        {...(selectedRepo ? { selectedRepo } : {})}
        canWrite={selectedRepo?.permissions?.push === true}
        comments={pane?.comments}
        commentsFailure={pane?.commentsFailure}
        labels={pane?.labels}
        assignees={pane?.assignees}
        links={pane?.links}
        linksFailure={pane?.linksFailure}
        recordFailure={pane?.recordFailure}
        {...(pane?.dependencies ? { dependencies: pane.dependencies } : {})}
        {...(pane?.attachments ? { attachments: pane.attachments } : {})}
        href={selfUrl(c)}
        repos={repos}
        topics={topics}
        mine={mine}
        read={{
          repositories: repositories.length,
          capped: repositories.length >= REPOSITORY_CAP,
        }}
        today={new Date(deps.now() * 1000).toISOString().slice(0, 10)}
      />,
      { title: "Issues", viewer: { login }, console: true },
    );
  });
}
