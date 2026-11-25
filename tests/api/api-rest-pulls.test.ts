import { describe, expect, test } from "bun:test";

import { statsDecision } from "../../scripts/backfill-pull-stats";

import { COMMIT, FEATURE, NOW, README, SUBTREE, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("REST tier 1", () => {
  test("a pull request without measured stats says null, and the single read fills it", async () => {
    const calls = { diffCommit: 0 };
    const { request, store } = await fixture({ calls });

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    await store.repo("acme/widgets").pulls.put(
      {
        id: "2",
        version: 1,
        number: 2,
        title: "Another change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature-two",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    // A legacy record has no measurement, and the list must not invent one: null is
    // "not measured", which a client can tell apart from "no changes". No diff is paid.
    const listedBefore = await json<Array<Record<string, number | null>>>(
      await request("/api/v3/repos/acme/widgets/pulls"),
    );
    expect(listedBefore).toHaveLength(2);
    expect(listedBefore.every((item) => item.additions === null)).toBe(true);
    expect(listedBefore.every((item) => item.deletions === null)).toBe(true);
    expect(listedBefore.every((item) => item.changed_files === null)).toBe(true);
    expect(listedBefore.every((item) => item.commits === null)).toBe(true);
    expect(calls.diffCommit).toBe(0);

    // The safety net: one single-pull read measures, answers and writes it down.
    const pull = await json<Record<string, number>>(
      await request("/api/v3/repos/acme/widgets/pulls/1"),
    );
    expect(calls.diffCommit).toBe(1);
    expect(pull.additions).toBe(1);
    expect(pull.deletions).toBe(0);
    expect(pull.changed_files).toBe(1);
    // The base itself is the merge base for this legacy record, so it has no commits of
    // its own; a measured zero is a fact here, unlike the unmeasured null above.
    expect(pull.commits).toBe(0);

    const stored = await store.repo("acme/widgets").pulls.get("1");
    expect(stored?.stats).toMatchObject({
      headSha: COMMIT,
      baseSha: COMMIT,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      commits: 0,
    });
    // A measurement is not an edit: the record must not move up the "updated" sort.
    expect(stored?.updatedAt).toBe(NOW);

    const listedAfter = await json<Array<Record<string, number | null>>>(
      await request("/api/v3/repos/acme/widgets/pulls"),
    );
    const additionsOf = (items: Array<Record<string, number | null>>, number: number) =>
      items.find((item) => item.number === number)?.additions;
    expect(additionsOf(listedAfter, 1)).toBe(1);
    expect(additionsOf(listedAfter, 2)).toBeNull(); // still unmeasured, still no diff
    expect(calls.diffCommit).toBe(1);
  });

  test("a pull whose head is another repository is never given a number", async () => {
    const calls = { diffCommit: 0 };
    const { request, store } = await fixture({ calls });

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "From elsewhere",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        headRepo: "other/widgets",
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const pull = await json<Record<string, number | null>>(
      await request("/api/v3/repos/acme/widgets/pulls/1"),
    );
    // The diff lives in the other repository; this one has no number to give and does not
    // pretend the change is empty.
    expect(pull.additions).toBeNull();
    expect(pull.deletions).toBeNull();
    expect(pull.changed_files).toBeNull();
    expect(calls.diffCommit).toBe(0);

    expect(await store.repo("acme/widgets").pulls.get("1")).not.toHaveProperty("stats");
  });

  test("the backfill decides from the record alone", () => {
    const record = {
      id: "1",
      version: 1,
      number: 1,
      title: "Change",
      body: "",
      state: "open" as const,
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: COMMIT,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const measured = {
      headSha: COMMIT,
      baseSha: COMMIT,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      commits: 1,
    };

    expect(statsDecision(record, "acme/widgets")).toBe("missing");
    expect(statsDecision({ ...record, stats: measured }, "acme/widgets")).toBe("current");
    // Sizes written before commit counting existed are still a measurement of these tips;
    // the count is what is missing, and the backfill fills it rather than leaving null.
    expect(
      statsDecision(
        {
          ...record,
          stats: { additions: 1, deletions: 0, changedFiles: 1, headSha: COMMIT, baseSha: COMMIT },
        },
        "acme/widgets",
      ),
    ).toBe("uncounted");
    // The head moved after the measurement: the number describes a commit nobody sees.
    expect(statsDecision({ ...record, headSha: FEATURE, stats: measured }, "acme/widgets")).toBe(
      "stale",
    );
    // A retarget moves the base, and the diff is against a different tree.
    expect(
      statsDecision(
        { ...record, baseRef: "next", baseSha: FEATURE, stats: measured },
        "acme/widgets",
      ),
    ).toBe("stale");
    // A head in another repository has no diff this one can read, so nothing is invented.
    expect(
      statsDecision({ ...record, headRepo: "other/widgets", stats: measured }, "acme/widgets"),
    ).toBe("unmeasurable");
  });

  test("serves a pull request's commits as commit objects, oldest first", async () => {
    const head = "d".repeat(40);
    const earlier = "e".repeat(40);
    const { request, store } = await fixture({
      headCommits: [
        { id: head, summary: "feat: retry a failed hook once", body: "Because." },
        { id: earlier, summary: "feat: start the retry", body: "" },
      ],
    });

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: head,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const commits = await json<
      Array<{ sha: string; commit: { message: string; author: { email: string } } }>
    >(await request("/api/v3/repos/acme/widgets/pulls/1/commits"));

    // The walk stops at the merge base, so only the commits the base lacks are listed —
    // oldest first, as GitHub orders `/pulls/:n/commits`. `commitJson` is async, and
    // pushing the promise used to serve a page of `[{}]`.
    expect(commits.map((commit) => commit.sha)).toEqual([earlier, head]);
    expect(commits[1]?.commit.message).toBe("feat: retry a failed hook once\n\nBecause.");
    expect(commits[1]?.commit.author.email).toBe("octocat@example.com");
  });

  test("the contents listing and the tree API name the same entries", async () => {
    const { request } = await fixture();

    const listing = async (path: string) =>
      (await json<Array<{ name: string; path: string }>>(await request(path)))
        .map((entry) => entry.name)
        .sort();
    const tree = async (path: string) =>
      (await json<{ tree: Array<{ path: string }> }>(await request(path))).tree
        .map((entry) => entry.path)
        .sort();

    // Both routes read one directory through the same walk, so neither can list a level the
    // other does not. The root is read from the branch tip and the subtree from its own sha;
    // the tree API names a subtree's entries from that subtree's root, while a contents
    // listing keeps the repository-root path, so the names are the shared fact.
    expect(await listing("/api/v3/repos/acme/widgets/contents")).toEqual(
      await tree("/api/v3/repos/acme/widgets/git/trees/main"),
    );
    expect(await listing("/api/v3/repos/acme/widgets/contents/src")).toEqual(
      await tree(`/api/v3/repos/acme/widgets/git/trees/${SUBTREE}`),
    );
    expect(await listing("/api/v3/repos/acme/widgets/contents")).toEqual(["README.md", "src"]);

    const nested = await json<Array<{ path: string }>>(
      await request("/api/v3/repos/acme/widgets/contents/src"),
    );
    expect(nested.map((entry) => entry.path)).toEqual(["src/index.ts"]);
  });
});
