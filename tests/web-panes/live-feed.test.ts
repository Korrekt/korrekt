import { describe, expect, test } from "bun:test";
import type { IssueRecord, Store } from "../../src/store/types";
import { repositoryWatermark } from "../../src/web/live";
import { numericId } from "../../src/api/v3/helpers";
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

    expect(await repositoryWatermark(rt, KEY)).toBe("0:");

    await store.repo(KEY).issues.put(issue(1, NOW), 0);
    expect(await repositoryWatermark(rt, KEY)).toBe(`1:${AT_NOW}`);

    // A second write, a minute later: both halves move, and either one alone is enough to
    // tell a watching tab that its page is old.
    await store.repo(KEY).issues.put(issue(2, NOW + 60), 0);
    expect(await repositoryWatermark(rt, KEY)).toBe(
      `2:${new Date((NOW + 60) * 1000).toISOString()}`,
    );
  });

  test("the newest revision wins even when it is not the last record written", async () => {
    const { store } = await fixture();
    const rt = runtimeFor(store);
    await store.repo(KEY).issues.put(issue(9, NOW + 5), 0);
    await store.repo(KEY).issues.put(issue(1, NOW + 90), 0);
    expect(await repositoryWatermark(rt, KEY)).toBe(
      `2:${new Date((NOW + 90) * 1000).toISOString()}`,
    );
  });

  test("a store with no revision, or one that cannot answer, has no watermark", async () => {
    // The JSONL double serves no console and therefore has nothing to compare.
    const absent = { deps: { deps: { store: {} } } } as unknown as WebRuntime;
    expect(await repositoryWatermark(absent, KEY)).toBeUndefined();

    const down = {
      deps: {
        deps: {
          store: {
            repositoryRevision: () => {
              throw new Error("the store is down");
            },
          },
        },
      },
    } as unknown as WebRuntime;
    // No watermark is a console with no feed, not a console that fails.
    expect(await repositoryWatermark(down, KEY)).toBeUndefined();
  });

  test("a comment or a card moves the same revision the issue list serves", async () => {
    const { store } = await fixture();
    const rt = runtimeFor(store);
    await store.repo(KEY).issues.put(issue(1, NOW), 0);
    expect(await repositoryWatermark(rt, KEY)).toBe(`1:${AT_NOW}`);

    // A comment is a row of its own: an insert moves the count, and its time moves the
    // maximum. Either half alone is enough to tell a watching tab its page is old.
    await store.repo(KEY).comments.put(
      {
        id: "c1",
        version: 1,
        subjectType: "issue",
        subjectNumber: 1,
        author: { sub: "user-1", login: "octocat" },
        body: "the body is not part of the revision",
        createdAt: NOW + 30,
        updatedAt: NOW + 30,
      },
      0,
    );
    expect(await repositoryWatermark(rt, KEY)).toBe(
      `2:${new Date((NOW + 30) * 1000).toISOString()}`,
    );

    // A card is what a board draws; moving one is a write the board should hear.
    await store.repo(KEY).projectCards.put(
      {
        id: "card-1",
        version: 1,
        projectId: "p1",
        columnId: "c1",
        subjectKind: "issue",
        subjectNumber: 1,
        position: 0,
        createdAt: NOW + 40,
        updatedAt: NOW + 40,
      },
      0,
    );
    expect(await repositoryWatermark(rt, KEY)).toBe(
      `3:${new Date((NOW + 40) * 1000).toISOString()}`,
    );
  });

  test("the page carries the feed's address and the revision it was drawn from", async () => {
    const { app, store } = await fixture();
    const cookie = await sessionCookie(app);

    const empty = await (await app.request(`/${KEY}/issues`, { headers: { cookie } })).text();
    expect(empty).toContain(`data-live-href="/${KEY}/live"`);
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

describe("the console pages and the feed route (0098)", () => {
  const decoder = new TextDecoder();

  test("the pull console and a board open the same repository feed", async () => {
    const { app, store } = await fixture();
    const cookie = await sessionCookie(app);

    const pulls = await (await app.request(`/${KEY}/pulls`, { headers: { cookie } })).text();
    expect(pulls).toContain(`data-live-href="/${KEY}/live"`);
    expect(pulls).toContain('data-live-at="0:"');
    expect(pulls).toContain("new EventSource(");

    await store.repo(KEY).projects.put(
      {
        id: "p1",
        version: 1,
        name: "Release",
        body: "",
        state: "open",
        columns: [{ id: "c1", name: "Todo" }],
        createdBy: "octocat",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    const board = await app.request(`/${KEY}/projects/${numericId("p1")}`, {
      headers: { cookie },
    });
    expect(board.status).toBe(200);
    const html = await board.text();
    expect(html).toContain(`data-live-href="/${KEY}/live"`);
    expect(html).toContain("data-live-notice");
  });

  test("the stream is mounted where the console is, and refuses an unknown repository", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);

    const unknown = await app.request("/nobody/widgets/live", { headers: { cookie } });
    expect(unknown.status).toBe(404);

    const known = await app.request(`/${KEY}/live`, { headers: { cookie } });
    expect(known.status).toBe(200);
    expect(known.headers.get("content-type")).toContain("text/event-stream");
    const reader = known.body!.getReader();
    expect(decoder.decode((await reader.read()).value)).toContain("event: live");
    await reader.cancel();
  });
});
