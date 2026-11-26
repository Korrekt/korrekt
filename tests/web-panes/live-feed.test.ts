import { describe, expect, test } from "bun:test";
import { Hono } from "hono";

import type { IssueRecord, Store } from "../../src/store/types";
import { issueWatermark, liveFeedRoute, type LiveFeed } from "../../src/web/live";
import type { WebRuntime } from "../../src/web/runtime/chain";
import { NOW, fixture, installCleanup, sessionCookie } from "../api/fixtures";

installCleanup();

const KEY = "acme/widgets";
const AT_NOW = new Date(NOW * 1000).toISOString();

function issue(number: number, updatedAt: number): IssueRecord {
  return {
    id: String(number),
    version: 1,
    number,
    title: `Record ${number}`,
    body: "",
    state: "open",
    locked: false,
    author: { sub: "user-1", login: "octocat" },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: NOW,
    updatedAt,
  };
}

/** The runtime the watermark reads: the store it already answers pages from. */
function runtimeFor(store: Store): WebRuntime {
  return { deps: { deps: { store } } } as unknown as WebRuntime;
}

describe("the console's watermark (0096)", () => {
  test("is the issue count and the newest revision, and moves when a record is written", async () => {
    const { store } = await fixture();
    const rt = runtimeFor(store);

    expect(await issueWatermark(rt, KEY)).toBe("0:");

    await store.repo(KEY).issues.put(issue(1, NOW), 0);
    expect(await issueWatermark(rt, KEY)).toBe(`1:${AT_NOW}`);

    // A second write, a minute later: both halves move, and either one alone is enough to
    // tell a watching tab that its page is old.
    await store.repo(KEY).issues.put(issue(2, NOW + 60), 0);
    expect(await issueWatermark(rt, KEY)).toBe(`2:${new Date((NOW + 60) * 1000).toISOString()}`);
  });

  test("the newest revision wins even when it is not the last record written", async () => {
    const { store } = await fixture();
    const rt = runtimeFor(store);
    await store.repo(KEY).issues.put(issue(9, NOW + 5), 0);
    await store.repo(KEY).issues.put(issue(1, NOW + 90), 0);
    expect(await issueWatermark(rt, KEY)).toBe(`2:${new Date((NOW + 90) * 1000).toISOString()}`);
  });

  test("a store that cannot answer has no watermark", async () => {
    const down = {
      deps: {
        deps: {
          store: {
            repo: () => {
              throw new Error("the store is down");
            },
          },
        },
      },
    } as unknown as WebRuntime;
    // No watermark is a console with no feed, not a console that fails.
    expect(await issueWatermark(down, KEY)).toBeUndefined();
  });

  test("the page carries the feed's address and the revision it was drawn from", async () => {
    const { app, store } = await fixture();
    const cookie = await sessionCookie(app);

    const empty = await (await app.request(`/${KEY}/issues`, { headers: { cookie } })).text();
    expect(empty).toContain(`data-live-href="/${KEY}/issues/live"`);
    expect(empty).toContain('data-live-at="0:"');
    expect(empty).toContain("data-live-notice");
    expect(empty).toContain("new EventSource(");

    await store.repo(KEY).issues.put(issue(1, NOW), 0);
    const fresh = await (await app.request(`/${KEY}/issues`, { headers: { cookie } })).text();
    // The page that was open before the write carries "0:"; this one carries the revision
    // the feed will serve, which is what makes the first event say "you are stale".
    expect(fresh).toContain(`data-live-at="1:${AT_NOW}"`);

    const other = await (await app.request("/login", { headers: { cookie } })).text();
    expect(other).not.toContain("data-live-href");
    expect(other).not.toContain("EventSource");
  });
});

describe("the change feed (0096)", () => {
  /**
   * A sleep the test drives, so a poll happens on demand rather than on a wall clock.
   * `step` waits for the loop to register its next wait before releasing it — the first
   * wait is registered a microtask after the event the reader just consumed.
   */
  function clockwork() {
    const waiting: Array<() => void> = [];
    return {
      sleep: (_ms: number) => new Promise<void>((resolve) => waiting.push(resolve)),
      waiting: () => waiting.length,
      step: async () => {
        while (waiting.length === 0) await Bun.sleep(1);
        waiting.shift()!();
        await Bun.sleep(1);
      },
    };
  }

  function feedApp(feed: Partial<LiveFeed> & Pick<LiveFeed, "read">) {
    const app = new Hono();
    app.get(
      "/live",
      liveFeedRoute({
        access: async () => "ok",
        intervalMs: 1,
        keepAliveMs: 60_000,
        now: () => NOW,
        ...feed,
      }),
    );
    return app;
  }

  const decoder = new TextDecoder();

  test("sends the revision it finds, then only when it moves", async () => {
    let value = "1:a";
    let reads = 0;
    const clock = clockwork();
    const answer = await feedApp({
      read: async () => {
        reads += 1;
        return value;
      },
      sleep: clock.sleep,
    }).request("/live");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toContain("text/event-stream");

    const reader = answer.body!.getReader();
    const first = decoder.decode((await reader.read()).value);
    expect(first).toContain("event: live");
    expect(first).toContain("1:a");

    // Nothing moved: a poll that answers the same revision writes nothing at all. The one
    // pending read is kept across both halves, because a second `read()` queued behind it
    // would consume the next event and the test would wait for one that never comes.
    const pending = reader.read();
    await clock.step();
    expect(reads).toBe(2);
    expect(
      await Promise.race([pending.then(() => "event"), Bun.sleep(20).then(() => "none")]),
    ).toBe("none");

    value = "2:b";
    await clock.step();
    const next = decoder.decode((await pending).value);
    expect(next).toContain("event: live");
    expect(next).toContain("2:b");

    await reader.cancel();
  });

  test("a read that failed moved nothing", async () => {
    let fail = true;
    let reads = 0;
    const clock = clockwork();
    const answer = await feedApp({
      read: async () => {
        reads += 1;
        if (fail) throw new Error("the store could not be read");
        return "1:a";
      },
      sleep: clock.sleep,
    }).request("/live");

    const reader = answer.body!.getReader();
    // The first poll failed, so the stream is open and silent rather than wrong.
    const pending = reader.read();
    expect(
      await Promise.race([pending.then(() => "event"), Bun.sleep(20).then(() => "none")]),
    ).toBe("none");
    expect(reads).toBe(1);

    fail = false;
    await clock.step();
    expect(decoder.decode((await pending).value)).toContain("1:a");
    await reader.cancel();
  });

  test("a tab that goes away stops the poll without an error", async () => {
    let value = "1:a";
    let reads = 0;
    const clock = clockwork();
    const answer = await feedApp({
      read: async () => {
        reads += 1;
        return value;
      },
      sleep: clock.sleep,
    }).request("/live");
    const reader = answer.body!.getReader();
    await reader.read();

    await reader.cancel();
    // The poll after the disconnect must not run, write, throw, or schedule another one.
    value = "2:b";
    await Bun.sleep(10);
    expect(reads).toBe(1);
    expect(clock.waiting()).toBeLessThanOrEqual(1);
  });

  test("a connection ends at its cap, so the next one asks for access again", async () => {
    let reads = 0;
    const clock = clockwork();
    const answer = await feedApp({
      read: async () => {
        reads += 1;
        return "1:a";
      },
      sleep: clock.sleep,
      maxMs: 3,
    }).request("/live");
    const reader = answer.body!.getReader();
    expect(decoder.decode((await reader.read()).value)).toContain("1:a");

    // Three polls at one millisecond each is the whole connection; the stream then closes
    // and the browser's own reconnect is what re-runs the access check.
    for (let poll = 0; poll < 3; poll += 1) await clock.step();
    expect((await reader.read()).done).toBe(true);
    expect(reads).toBe(3);
  });

  test("a feed the caller may not have is a 404, and one that cannot be checked is a 503", async () => {
    expect(
      (await feedApp({ read: async () => "1:a", access: async () => "missing" }).request("/live"))
        .status,
    ).toBe(404);
    expect(
      (
        await feedApp({
          read: async () => "1:a",
          access: async () => "unavailable",
        }).request("/live")
      ).status,
    ).toBe(503);
  });

  test("the stream is mounted where the console is, and refuses an unknown repository", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);

    const unknown = await app.request("/nobody/widgets/issues/live", { headers: { cookie } });
    expect(unknown.status).toBe(404);

    const known = await app.request(`/${KEY}/issues/live`, { headers: { cookie } });
    expect(known.status).toBe(200);
    expect(known.headers.get("content-type")).toContain("text/event-stream");
    const reader = known.body!.getReader();
    expect(decoder.decode((await reader.read()).value)).toContain("event: live");
    await reader.cancel();
  });
});
