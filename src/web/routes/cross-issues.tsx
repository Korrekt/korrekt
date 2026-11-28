import type { Hono } from "hono";
import {
  compareSubjects,
  matchesSearchQuery,
  parseSearchQuery,
  type SearchQuery,
} from "../../lib/search-query";
import { CrossIssueConsolePage, consoleView } from "../console";
import type { ConsoleViewLink, ScopeCount } from "../console";
import type { IssuePaneRead } from "../runtime/issue-pane";
import { readCrossScope, REPOSITORY_CAP } from "../runtime/cross-scope";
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
 *
 * The board is one of this page's views and stays in the console: the wall is the records
 * pane, the filters are still the rail and the record still opens beside it (0114). Only a
 * wall's grouping is an arrangement, so `group=repo` is the one control the bar adds.
 */

/** The arrangements this page offers. */
const VIEWS: ConsoleViewLink[] = [
  { id: "board", label: "Board" },
  { id: "backlog", label: "Backlog" },
  { id: "issues", label: "Issues" },
  { id: "gantt", label: "Gantt" },
];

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
  const { deps, viewer, selfUrl, listLimit, loadMoreHref, issueRepo, readIssuePane } = rt;

  web.get("/issues", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const raw = c.req.query("q") ?? "";
    // An address that names an arrangement this page does not offer draws the list.
    const namedView = consoleView(c.req.query("view"));
    const view = VIEWS.some((offered) => offered.id === namedView) ? namedView : "issues";
    const grouped = c.req.query("group") === "repo";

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

    // The stored card order is a board's, so only a wall reads it (0113).
    const { repositories, entries } = await readCrossScope(c, rt, {
      wantsComments,
      withPositions: view === "board",
    });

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

    // A wall reads both states: `Done` is a column, so a filter that kept only the reader's
    // state would draw it empty. Its cards are the same rows the list projects (0114).
    const boardRows =
      view === "board"
        ? entries
            .filter((entry) => matchesSearchQuery(parsed, entry.subject, { viewer: login }))
            .map((entry) => entry.row)
        : undefined;
    const writable =
      view === "board"
        ? new Set(
            repositories
              .filter((repo) => repo.permissions?.push === true)
              .map((repo) => repo.full_name),
          )
        : undefined;
    const boardPositions =
      view === "board"
        ? new Map(
            entries
              .filter((entry) => entry.position !== undefined)
              .map((entry) => [`${entry.row.repo}#${entry.row.number}`, entry.position as number]),
          )
        : undefined;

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
        // A wall has no rows to load more of: every card is already on it (0114).
        {...(view === "board" ? {} : { moreHref: loadMoreHref(c, limit, issues.length) })}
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
        grouped={grouped}
        {...(boardRows ? { boardRows } : {})}
        {...(writable ? { writable } : {})}
        {...(boardPositions ? { boardPositions } : {})}
      />,
      { title: "Issues", viewer: { login }, console: true },
    );
  });
}
