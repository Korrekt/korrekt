import { mentionsOf } from "../../policy/mentions";
import type { Stage6 } from "./chain";
import { matchesSearchQuery, parseSearchQuery } from "../../lib/search-query";
import { DashboardPage } from "../pages";
import type { SearchSubject } from "../../lib/search-query";
import type { DashboardItem } from "../pages";
import type { RepoJson, WebContext } from "./types";

export function dashboardRuntime(rt: Stage6) {
  const { deps, apiJson } = rt;
  /**
   * The personal dashboards (P14). Read from the store rather than by looping over the
   * REST issue list: the visible repositories come from the API (one access decision per
   * repository), and then a projection read is cheaper and can see comments, which the
   * list endpoint does not include.
   */
  async function dashboard(
    c: WebContext,
    kind: "issues" | "pulls",
    login: string,
  ): Promise<Response | undefined> {
    const repos =
      (await apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.map((repo) => repo.full_name) ??
      [];
    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const defaultView = kind === "issues" ? "assigned" : "review";
    const view = c.req.query("view") ?? defaultView;
    // The same parser the API uses (src/lib/search-query/), so a qualifier means one
    // thing everywhere rather than drifting into a second, weaker dialect here.
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const searching = query.terms.length > 0 || query.clauses.length > 0;

    const items: DashboardItem[] = [];
    const counts: Record<string, number> = {};
    const openOnly = state === "open";
    // `is:`/`state:` in the query decide the state; otherwise the page's toggle does.
    const stateInQuery = query.clauses.some(
      (clause) => clause.qualifier === "is" || clause.qualifier === "state",
    );

    for (const repoKey of repos) {
      const repo = deps.deps.store.repo(repoKey);
      const labels = new Map((await repo.labels.list()).map((label) => [label.name, label.color]));
      const milestones = new Map(
        (await repo.milestones.list()).map((item) => [item.number, item.title]),
      );
      const comments = await repo.comments.list();
      const reviewedBy = new Map<number, string[]>();
      for (const review of await repo.reviews.list()) {
        const logins = reviewedBy.get(review.pullNumber) ?? [];
        logins.push(review.author.login);
        reviewedBy.set(review.pullNumber, logins);
      }
      const reviewComments = new Map<number, Array<{ body: string; login: string }>>();
      for (const comment of await repo.reviewComments.list()) {
        const bodies = reviewComments.get(comment.pullNumber) ?? [];
        bodies.push({ body: comment.body, login: comment.author.login });
        reviewComments.set(comment.pullNumber, bodies);
      }

      const thread = (subjectType: "issue" | "pull", number: number) => {
        const texts: string[] = [];
        const mentions: string[] = [];
        const record = (body: string, author: string) => {
          texts.push(body);
          // Mentioning yourself does not put the issue on your own dashboard.
          if (author.toLowerCase() === login.toLowerCase()) return;
          // The same rule that decides what notifies (0105), so a fence or an address does
          // not put a record on a dashboard that would not have sent a notification.
          mentions.push(...mentionsOf(body));
        };

        for (const comment of comments) {
          if (comment.subjectType !== subjectType || comment.subjectNumber !== number) continue;
          record(comment.body, comment.author.login);
        }
        // Review comments are comments on the pull request, so a mention there is a
        // mention here as well.
        if (subjectType === "pull") {
          for (const comment of reviewComments.get(number) ?? [])
            record(comment.body, comment.login);
        }
        return { texts, mentions };
      };

      const entries =
        kind === "issues"
          ? (await repo.issues.list()).map((issue) => {
              const discussion = thread("issue", issue.number);
              const subject: SearchSubject = {
                kind: "issue",
                repo: repoKey,
                title: issue.title,
                body: issue.body,
                comments: discussion.texts,
                state: issue.state,
                author: issue.author.login,
                assignees: issue.assignees,
                labels: issue.labels,
                milestone:
                  issue.milestone === undefined ? "" : (milestones.get(issue.milestone) ?? ""),
                milestoneNumber: issue.milestone ?? 0,
                mentions: discussion.mentions,
                createdAt: issue.createdAt,
                updatedAt: issue.updatedAt,
                commentCount: discussion.texts.length,
              };
              return {
                number: issue.number,
                title: issue.title,
                state: issue.state as string,
                author: issue.author.login,
                assignees: issue.assignees,
                labels: issue.labels.map((name) => ({
                  name,
                  color: labels.get(name) ?? "888888",
                })),
                updatedAt: issue.updatedAt,
                subject,
              };
            })
          : (await repo.pulls.list()).map((pull) => {
              const discussion = thread("pull", pull.number);
              const subject: SearchSubject = {
                kind: "pull",
                repo: repoKey,
                title: pull.title,
                body: pull.body,
                comments: discussion.texts,
                state: pull.state,
                draft: pull.draft,
                author: pull.author.login,
                requestedReviewers: pull.requestedReviewers ?? [],
                reviewedBy: reviewedBy.get(pull.number) ?? [],
                mentions: discussion.mentions,
                createdAt: pull.createdAt,
                updatedAt: pull.updatedAt,
                commentCount: discussion.texts.length,
              };
              return {
                number: pull.number,
                title: pull.title,
                state: pull.state as string,
                author: pull.author.login,
                assignees: pull.requestedReviewers ?? [],
                labels: [] as Array<{ name: string; color: string }>,
                updatedAt: pull.updatedAt,
                subject,
              };
            });

      for (const entry of entries) {
        const matches: Record<string, boolean> = {
          assigned: entry.assignees.some((login_) => login_.toLowerCase() === login.toLowerCase()),
          created: entry.author.toLowerCase() === login.toLowerCase(),
          mentioned: (entry.subject.mentions ?? []).some(
            (login_) => login_.toLowerCase() === login.toLowerCase(),
          ),
        };
        if (kind === "pulls") matches.review = matches.assigned === true;

        // Counts are for the current state filter, so a tab never promises more than it
        // shows.
        for (const [name, hit] of Object.entries(matches)) {
          if (!hit) continue;
          if (openOnly !== (entry.state === "open")) continue;
          counts[name] = (counts[name] ?? 0) + 1;
        }

        if (searching) {
          // The query says whose work you want, so it replaces the tab rather than
          // intersecting with one chosen before you typed.
          if (!matchesSearchQuery(query, entry.subject, { viewer: login })) continue;
          if (!stateInQuery && openOnly !== (entry.state === "open")) continue;
        } else {
          if (!matches[view]) continue;
          if (openOnly !== (entry.state === "open")) continue;
        }

        items.push({
          repo: repoKey,
          number: entry.number,
          title: entry.title,
          state: entry.state,
          kind: kind === "issues" ? "issue" : "pull",
          labels: entry.labels,
          updatedAt: entry.updatedAt,
        });
      }
    }

    items.sort((left, right) => right.updatedAt - left.updatedAt);

    const tabs =
      kind === "issues"
        ? [
            { id: "assigned", label: "Assigned", count: counts.assigned ?? 0 },
            { id: "created", label: "Created", count: counts.created ?? 0 },
            { id: "mentioned", label: "Mentioned", count: counts.mentioned ?? 0 },
          ]
        : [
            { id: "review", label: "Review requested", count: counts.review ?? 0 },
            { id: "created", label: "Created", count: counts.created ?? 0 },
            { id: "mentioned", label: "Mentioned", count: counts.mentioned ?? 0 },
          ];

    const filter = (
      <form
        class="search search--page dashboard-search"
        role="search"
        method="get"
        action={`/${kind}`}
      >
        <input
          type="search"
          name="q"
          value={query.raw}
          placeholder={kind === "issues" ? "Search your issues" : "Search your pull requests"}
          aria-label="Search"
        />
        {view !== defaultView ? <input type="hidden" name="view" value={view} /> : null}
        {state === "closed" ? <input type="hidden" name="state" value="closed" /> : null}
      </form>
    );

    return c.render(
      <DashboardPage
        kind={kind}
        tabs={tabs}
        active={view}
        state={state}
        items={items}
        viewer={login}
        filter={filter}
      />,
      { title: kind === "issues" ? "Your issues" : "Your pull requests", viewer: { login } },
    );
  }

  return { dashboard };
}

export type DashboardRuntime = ReturnType<typeof dashboardRuntime>;
