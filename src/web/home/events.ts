import type { Store } from "../../store/types";

/**
 * The home radar's events (0106).
 *
 * A ball is a record that appeared: an issue opened, a pull request opened, a comment, a
 * review. Nothing is derived from a counter and nothing is invented — if there is no
 * record, there is no ball — which is what keeps a quiet repository quiet.
 *
 * The read is bounded on purpose. Home is opened far more often than any other page, so it
 * takes the newest `PER_REPO` records per kind per repository and never walks a history;
 * the window then cuts by time. A repository with nothing in the window keeps its lane and
 * loses its balls: the lane is the map, the balls are what happened on it.
 */
export type EventKind = "issue" | "pull" | "comment" | "review" | "push";

export interface HomeEvent {
  at: number;
  kind: EventKind;
  /** `owner/name`. */
  repo: string;
  /** The issue or pull this belongs to; it is the link's target. */
  number: number;
  title: string;
  actor: string;
  /** Whether the viewer is in it: their record, their assignment, their review request. */
  mine: boolean;
}

export interface HomeLane {
  repo: string;
  events: HomeEvent[];
  /** The events that involve the viewer, in the same window. */
  mine: number;
}

/** Newest records per kind per repository. A page, not a history. */
const PER_REPO = 40;

export interface HomeDeps {
  store: Store;
  /**
   * A repository's branch tips, as the substrate reports them. Injected rather than read
   * from a client here, so the read is testable and the caller decides which client.
   */
  branches?: (repo: string) => Promise<Array<{ name: string; at?: number }>>;
  /** The repositories the viewer may read, already decided by the API. */
  repos: string[];
  now: number;
  /** How far back the window reaches. */
  since: number;
  viewer: string;
}

export async function homeEvents(
  deps: HomeDeps,
): Promise<{ lanes: HomeLane[]; events: HomeEvent[] }> {
  const viewer = deps.viewer.toLowerCase();

  // The repositories are read in parallel: the store answers each read on the same
  // connection, so a hundred repositories sequentially is a hundred waits and this page is
  // opened more often than any other (0106).
  const read = deps.repos.map(async (repo) => {
    const bucket = deps.store.repo(repo);
    const events: HomeEvent[] = [];

    const [issues, pulls, comments, reviews, reviewComments] = await Promise.all([
      bucket.issues.list(),
      bucket.pulls.list(),
      bucket.comments.list(),
      bucket.reviews.list(),
      bucket.reviewComments.list(),
    ]);

    const titles = new Map<number, string>();
    for (const issue of issues) titles.set(issue.number, issue.title);
    for (const pull of pulls) titles.set(pull.number, pull.title);

    /** The viewer's name on this record, by any of the ways it can be there. */
    const involves = (logins: Array<string | undefined>) =>
      logins.some((login) => login?.toLowerCase() === viewer);

    for (const issue of issues.slice(-PER_REPO)) {
      events.push({
        at: issue.createdAt,
        kind: "issue",
        repo,
        number: issue.number,
        title: issue.title,
        actor: issue.author.login,
        mine: involves([issue.author.login, ...issue.assignees]),
      });
    }
    for (const pull of pulls.slice(-PER_REPO)) {
      events.push({
        at: pull.createdAt,
        kind: "pull",
        repo,
        number: pull.number,
        title: pull.title,
        actor: pull.author.login,
        mine: involves([pull.author.login, ...(pull.requestedReviewers ?? [])]),
      });
    }
    for (const comment of comments.slice(-PER_REPO)) {
      const title = titles.get(comment.subjectNumber);
      if (title === undefined) continue;
      events.push({
        at: comment.createdAt,
        kind: "comment",
        repo,
        number: comment.subjectNumber,
        title,
        actor: comment.author.login,
        mine: involves([comment.author.login]),
      });
    }
    for (const review of reviews.slice(-PER_REPO)) {
      const title = titles.get(review.pullNumber);
      if (title === undefined) continue;
      events.push({
        at: review.submittedAt,
        kind: "review",
        repo,
        number: review.pullNumber,
        title,
        actor: review.author.login,
        mine: involves([review.author.login]),
      });
    }
    for (const comment of reviewComments.slice(-PER_REPO)) {
      const title = titles.get(comment.pullNumber);
      if (title === undefined) continue;
      events.push({
        at: comment.createdAt,
        kind: "comment",
        repo,
        number: comment.pullNumber,
        title,
        actor: comment.author.login,
        mine: involves([comment.author.login]),
      });
    }

    // A push is a ref, not a record, so it is the one kind read from the substrate. One
    // ball per repository per minute: a mirror sync moves two hundred branches in one
    // breath, and two hundred balls would say "something happened" two hundred times.
    const tips = (await deps.branches?.(repo).catch(() => [])) ?? [];
    const pushed = tips.filter(
      (ref) => ref.at !== undefined && ref.at >= deps.since && ref.at <= deps.now,
    );
    const byMinute = new Map<number, string[]>();
    for (const ref of pushed) {
      const minute = Math.floor((ref.at as number) / 60);
      byMinute.set(minute, [...(byMinute.get(minute) ?? []), ref.name]);
    }
    for (const [minute, names] of byMinute) {
      const first = names[0] ?? "";
      events.push({
        at: minute * 60,
        kind: "push",
        repo,
        number: 0,
        title: names.length === 1 ? first : `${names.length} branches`,
        // A ref carries no author: the substrate keeps the tip, not who moved it.
        actor: "",
        mine: false,
      });
    }

    const inWindow = events
      .filter((event) => event.at >= deps.since && event.at <= deps.now)
      .sort((a, b) => a.at - b.at);
    return { repo, events: inWindow, mine: inWindow.filter((e) => e.mine).length };
  });
  const lanes: HomeLane[] = await Promise.all(read);

  // Busiest lane first: the page is read top-down, and the top row should be the one with
  // the most to look at, not whichever repository sorts first alphabetically.
  lanes.sort((a, b) => b.events.length - a.events.length || a.repo.localeCompare(b.repo));
  const events = lanes.flatMap((lane) => lane.events).sort((a, b) => a.at - b.at);
  return { lanes, events };
}

/** The window a request names, and the one it gets when it names nothing. */
export const HOME_WINDOWS = ["8h", "24h", "48h", "7d"] as const;
export type HomeWindow = (typeof HOME_WINDOWS)[number];
export const DEFAULT_HOME_WINDOW: HomeWindow = "24h";

/**
 * The store's clock is epoch **seconds** (`now` in `src/index.ts` is `Date.now() / 1000`),
 * and every record timestamp is in the same unit. A window in milliseconds here would put
 * `since` in 1970, clamp every ball to the right edge and label the axis with 1970 times —
 * so the unit lives in one place and the name says which it is.
 */
const HOUR_SECONDS = 3_600;

export function windowMs(window: HomeWindow): number {
  switch (window) {
    case "8h":
      return 8 * HOUR_SECONDS;
    case "48h":
      return 48 * HOUR_SECONDS;
    case "7d":
      return 168 * HOUR_SECONDS;
    default:
      return 24 * HOUR_SECONDS;
  }
}

export function readWindow(value: string | undefined): HomeWindow {
  return HOME_WINDOWS.find((candidate) => candidate === value) ?? DEFAULT_HOME_WINDOW;
}
