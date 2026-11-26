import type { Stage3 } from "./chain";
import { LIST_PAGE_SIZE } from "./cookies";
import type { LinkedRecord } from "../console";
import type { WebContext } from "./types";

export function readingRuntime(rt: Stage3) {
  const { apiAnswer, sessionClaims } = rt;
  /**
   * The references recorded on one record's text (0071, 0090). Read for the selected record
   * and nothing else, the same way its comments are: the fact row decorates that record.
   * The endpoint answers only records this viewer may read, so an absent row means there is
   * nothing here to open.
   *
   * A 404 is a store with no link index (the JSONL double), which is "no links" rather than
   * a failure. A 5xx is a read that did not happen, and the row says so instead of showing
   * an empty Linked section that would claim there was nothing to open.
   */
  async function recordLinks(
    c: WebContext,
    key: string,
    number: number,
  ): Promise<{ links: LinkedRecord[]; failure?: { message?: string } }> {
    const answer = await apiAnswer<
      Array<{
        repository: string;
        number: number;
        kind: "issue" | "pull" | null;
        title: string | null;
        state: string | null;
        draft?: boolean;
      }>
    >(c, `/repos/${key}/issues/${number}/links`);
    if (!answer.ok) {
      return answer.status >= 500
        ? { links: [], failure: { message: answer.message } }
        : { links: [] };
    }
    return {
      links: answer.data.map((link) => ({
        repository: link.repository,
        number: link.number,
        ...(link.kind ? { kind: link.kind } : {}),
        ...(link.title ? { title: link.title } : {}),
        ...(link.state ? { state: link.state } : {}),
        ...(link.draft ? { draft: true } : {}),
      })),
    };
  }

  /**
   * The default branch's checks, rolled into the one claim the repository page draws.
   *
   * Checks live per commit, so this reads the head commit's runs and statuses and answers
   * the aggregate: failing beats pending beats passing. No checks at all is no chip — a
   * repository with nothing to run is not "passing", and a green mark nobody earned is the
   * one thing a state colour must not say.
   */
  async function headChecks(
    c: WebContext,
    key: string,
    sha: string,
  ): Promise<{ tone: "open" | "warn" | "fail"; label: string } | undefined> {
    const [runs, statuses] = await Promise.all([
      apiAnswer<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(
        c,
        `/repos/${key}/commits/${sha}/check-runs`,
      ),
      apiAnswer<Array<{ state: string }>>(c, `/repos/${key}/commits/${sha}/statuses`),
    ]);
    const states: string[] = [];
    for (const run of runs.ok ? (runs.data.check_runs ?? []) : []) {
      states.push(
        run.status !== "completed"
          ? "pending"
          : run.conclusion === "success" || run.conclusion === "skipped"
            ? "success"
            : run.conclusion === "neutral"
              ? "neutral"
              : "failure",
      );
    }
    for (const entry of statuses.ok ? (statuses.data ?? []) : []) {
      states.push(
        entry.state === "success" ? "success" : entry.state === "pending" ? "pending" : "failure",
      );
    }
    if (states.length === 0) return undefined;

    const failing = states.filter((state) => state === "failure").length;
    const pending = states.filter((state) => state === "pending").length;
    if (failing > 0) {
      return { tone: "fail", label: `Checks failing · ${failing} of ${states.length}` };
    }
    if (pending > 0) {
      return { tone: "warn", label: `Checks pending · ${pending} of ${states.length}` };
    }
    return { tone: "open", label: `Checks passing · ${states.length}` };
  }

  // The session is the browser's identity, and asking the API (`/user`) on every page
  // turned an anonymous visitor into a 401 per request. Signed-out means null here.
  async function viewer(c: WebContext): Promise<string | null> {
    const claims = await sessionClaims(c);
    return claims?.login ?? null;
  }

  // A return path is a local path or nothing: a login that redirects off-site is a
  // phishing primitive.
  function safeNext(value: string | undefined): string | undefined {
    if (!value || !value.startsWith("/") || value.startsWith("//")) return undefined;
    return value;
  }

  /**
   * The address this page was requested at, without the scheme and host.
   *
   * A pane that failed offers to read again, and it must ask for what the reader asked
   * for: rebuilding the query from parsed parts would silently change the filters a
   * reader put in the URL.
   */
  function selfUrl(c: WebContext): string {
    const url = new URL(c.req.url);
    return `${url.pathname}${url.search}`;
  }

  /** The visible slice: a `limit` in the address, bounded so one link cannot ask for all. */
  function listLimit(c: WebContext, total: number): number {
    const requested = Number(c.req.query("limit"));
    const limit =
      Number.isFinite(requested) && requested > 0
        ? Math.min(Math.floor(requested), 100)
        : LIST_PAGE_SIZE;
    return Math.min(limit, total);
  }

  function loadMoreHref(c: WebContext, limit: number, total: number): string | undefined {
    if (limit >= total) return undefined;
    const url = new URL(c.req.url);
    url.searchParams.set("limit", String(Math.min(limit + LIST_PAGE_SIZE, total)));
    return `${url.pathname}${url.search}`;
  }

  /** A repeated checkbox field, or no field at all, as the list the API expects. */
  function formList(value: unknown): string[] {
    if (Array.isArray(value)) return value.map(String).filter(Boolean);
    if (typeof value === "string" && value !== "") return [value];
    return [];
  }

  return { recordLinks, headChecks, viewer, safeNext, selfUrl, listLimit, loadMoreHref, formList };
}

export type ReadingRuntime = ReturnType<typeof readingRuntime>;
