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
   * The personal dashboard for pull requests (P14). `/issues` is the console over every
   * repository the reader can read (0112), so this is the only page left that is a
   * dashboard rather than a console.
   *
   * Read from the store rather than by looping over the REST issue list: the visible
   * repositories come from the API (one access decision per repository), and then a
   * projection read is cheaper and can see comments, which the list endpoint does not
   * include.
   */
  async function dashboard(c: WebContext, login: string): Promise<Response | undefined> {
    const repos =
      (await apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.map((repo) => repo.full_name) ??
      [];
    const state = c.req.query("state") === "closed" ? "closed" : "open";
    const view = c.req.query("view") ?? "review";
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

      const thread = (number: number) => {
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
          if (comment.subjectType !== "pull" || comment.subjectNumber !== number) continue;
          record(comment.body, comment.author.login);
        }
        // Review comments are comments on the pull request, so a mention there is a
        // mention here as well.
        for (const comment of reviewComments.get(number) ?? []) record(comment.body, comment.login);
        return { texts, mentions };
      };

      const entries = (await repo.pulls.list()).map((pull) => {
        const discussion = thread(pull.number);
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
          review: entry.assignees.some((login_) => login_.toLowerCase() === login.toLowerCase()),
          created: entry.author.toLowerCase() === login.toLowerCase(),
          mentioned: (entry.subject.mentions ?? []).some(
            (login_) => login_.toLowerCase() === login.toLowerCase(),
          ),
        };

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
          kind: "pull",
          labels: entry.labels,
          updatedAt: entry.updatedAt,
        });
      }
    }

    items.sort((left, right) => right.updatedAt - left.updatedAt);

    const tabs = [
      { id: "review", label: "Review requested", count: counts.review ?? 0 },
      { id: "created", label: "Created", count: counts.created ?? 0 },
      { id: "mentioned", label: "Mentioned", count: counts.mentioned ?? 0 },
    ];

    const filter = (
      <form class="search search--page dashboard-search" role="search" method="get" action="/pulls">
        <input
          type="search"
          name="q"
          value={query.raw}
          placeholder="Search your pull requests"
          aria-label="Search"
        />
        {view !== "review" ? <input type="hidden" name="view" value={view} /> : null}
        {state === "closed" ? <input type="hidden" name="state" value="closed" /> : null}
      </form>
    );

    return c.render(
      <DashboardPage
        kind="pulls"
        tabs={tabs}
        active={view}
        state={state}
        items={items}
        viewer={login}
        filter={filter}
      />,
      { title: "Your pull requests", viewer: { login } },
    );
  }

  return { dashboard };
}

export type DashboardRuntime = ReturnType<typeof dashboardRuntime>;
