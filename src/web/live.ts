import { streamSSE } from "hono/streaming";
import type { Hono } from "hono";

import type { Collection, IssueRecord } from "../store/types";
import type { WebRuntime } from "./runtime/chain";
import type { WebContext } from "./runtime/types";

/**
 * The console's change feed (0096).
 *
 * A reader watching an issue list should see another writer's change land without
 * touching reload, and nothing in the product may hold that fact in a replica's memory
 * (0012). So the feed is *derived from the store*: the web tier asks the store for the
 * newest revision of the records a console shows, on an interval, and emits only when the
 * answer moves. The store stays the one thing every replica shares; a bus would be a
 * second source of truth that only some replicas have.
 *
 * One long-lived connection per open tab, the same shape as the development reload (0066):
 * server-sent events, a keep-alive that also stops a proxy from buffering, and an abort
 * that ends the poll when the tab goes. A dropped stream is a closed tab or a flaky
 * network and is never worth failing a page over.
 */

/** How often a watching tab asks the store for the newest revision. */
export const LIVE_POLL_MS = 5_000;
/** Quiet enough to cost nothing, frequent enough that a proxy does not sit on the stream. */
export const LIVE_KEEPALIVE_MS = 15_000;
/**
 * A stream ends after an hour and the browser reconnects. That re-runs the access check, so
 * a reader whose access was revoked does not keep watching until they close the tab, and a
 * connection whose abort was missed cannot poll for longer than this.
 */
export const LIVE_STREAM_MS = 3_600_000;

/**
 * Every answer but "readable" keeps the page working and the feed closed. The distinction
 * matters: "not yours" is a 404 like everywhere else, while "I cannot check" is a 503 and
 * EventSource simply tries again — it must not be reported as a repository that vanished.
 */
export type FeedAccess = "ok" | "missing" | "unavailable";

export interface LiveFeed {
  /**
   * Whether this caller may watch the repository the feed is scoped to. Asked once per
   * connection, through the API, so the answer is the one every other route gets.
   */
  access: (c: WebContext) => Promise<FeedAccess>;
  /** The newest revision the store holds, or undefined when it could not be read now. */
  read: (c: WebContext) => Promise<string | undefined>;
  intervalMs?: number;
  keepAliveMs?: number;
  /** How long one connection lives before the client has to ask again. */
  maxMs?: number;
  /** Seconds, injected like every other clock so skew checks and pings stay testable. */
  now?: () => number;
  /** Injected by tests so a poll happens on demand rather than on a wall clock. */
  sleep?: (ms: number) => Promise<void>;
}

/** The newest issue by `updatedAt`, asked of the store as one row. */
export async function newestIssue(
  issues: Collection<IssueRecord>,
): Promise<IssueRecord | undefined> {
  if (issues.listPage) {
    const rows = await issues.listPage({
      limit: 1,
      offset: 0,
      filter: {},
      order: { field: "updatedAt", direction: "desc" },
    });
    return rows[0];
  }
  // The JSONL double keeps a projection and has no paged read. It is the development and
  // test store, where the whole list is the answer to the same question.
  const rows = await issues.list();
  return rows.reduce<IssueRecord | undefined>(
    (latest, row) => (latest === undefined || row.updatedAt > latest.updatedAt ? row : latest),
    undefined,
  );
}

/**
 * The issue console's watermark: how many issues the repository holds and the newest
 * revision among them.
 *
 * Both halves earn their place. A record edited, closed, labelled or commented on moves the
 * timestamp (a comment moves its issue's `updatedAt` too); a delete cannot move it, which
 * is what the count is for. A reaction or a dependency edge moves neither, and 0096 states
 * that limit rather than hiding it.
 *
 * Two queries on the store, not a request to the API. The API is the honest way to read
 * *content*, but every API call is charged to the reader's rate budget (0069), and a public
 * repository's reader has sixty an hour: a five-second poll would spend that in five
 * minutes and then break the very page the feed exists to keep current. A revision is not
 * content — the caller's access was answered once, when the stream opened — so this reads
 * the count and one row, and no budget is touched.
 */
export async function issueWatermark(rt: WebRuntime, key: string): Promise<string | undefined> {
  try {
    const issues = rt.deps.deps.store.repo(key).issues;
    const [total, newest] = await Promise.all([
      issues.count ? issues.count({}) : issues.size(),
      newestIssue(issues),
    ]);
    const at = newest ? new Date(newest.updatedAt * 1000).toISOString() : "";
    return `${total}:${at}`;
  } catch {
    // A store that cannot answer is a feed with nothing to say. The page is unaffected.
    return undefined;
  }
}

/** One stream per tab, closed by the tab, silent unless the watermark moves. */
export function liveFeedRoute(feed: LiveFeed) {
  const intervalMs = feed.intervalMs ?? LIVE_POLL_MS;
  const keepAliveMs = feed.keepAliveMs ?? LIVE_KEEPALIVE_MS;
  const maxPolls = Math.max(1, Math.ceil((feed.maxMs ?? LIVE_STREAM_MS) / Math.max(1, intervalMs)));
  const now = feed.now ?? (() => Math.floor(Date.now() / 1000));
  const sleep =
    feed.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  return async (c: WebContext): Promise<Response> => {
    const access = await feed.access(c);
    if (access === "missing") return c.notFound();
    if (access === "unavailable") return c.text("the feed cannot be authorized\n", 503);

    return streamSSE(c, async (stream) => {
      let stopped = false;
      let settle = () => {};
      const closed = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const stop = () => {
        if (stopped) return;
        stopped = true;
        settle();
      };
      // The keep-alive keeps a proxy from buffering the response and tells the client the
      // connection is still real. Its data is a clock reading, not a claim about records.
      const keepAlive = setInterval(() => {
        if (!stopped) void stream.writeSSE({ event: "ping", data: String(now()) });
      }, keepAliveMs);
      // The abort fires when the tab goes away — Hono cancels the response stream and
      // runs these subscribers — and that is what ends the loop. `writeSSE` swallows a
      // write to a closed stream, so the abort, not the write, is the signal.
      stream.onAbort(() => {
        clearInterval(keepAlive);
        stop();
      });

      // The first answer is sent even when the page already carries it: the page compares
      // the watermark it was rendered from with the one being served (0066's shape), and a
      // page drawn before the last write reloads on this very event.
      let current: string | undefined;
      let polls = 0;
      while (!stopped && polls < maxPolls) {
        polls += 1;
        const next = await feed.read(c).catch(() => undefined);
        if (stopped) break;
        // A read that failed moved nothing. Saying so would make a flaky store reload the
        // page in front of a reader who changed nothing.
        if (next !== undefined && next !== current) {
          current = next;
          await stream.writeSSE({ event: "live", data: next });
        }
        await Promise.race([sleep(intervalMs), closed]);
      }
      clearInterval(keepAlive);
      stop();
    });
  };
}

/**
 * The issue console's feed, mounted by the page that draws it. The route lives under the
 * console's own address so it is offered exactly where the console is. The access answer
 * is the API's — one request per connection, not one per poll.
 */
export function registerIssueLive(web: Hono, rt: WebRuntime): void {
  const keyOf = (c: WebContext) => `${c.req.param("owner")}/${c.req.param("repo")}`;

  web.get(
    "/:owner/:repo/issues/live",
    liveFeedRoute({
      access: async (c) => {
        const answer = await rt.apiAnswer(c, `/repos/${keyOf(c)}`);
        if (answer.ok) return "ok";
        return answer.status >= 500 ? "unavailable" : "missing";
      },
      read: (c) => issueWatermark(rt, keyOf(c)),
      now: () => rt.deps.now(),
    }),
  );
}
