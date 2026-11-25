import { afterEach, describe, expect, test } from "bun:test";
import { createMergeQueue } from "../../src/policy/merge-queue";
import { MERGED, cleanup, fixture } from "./fixtures";

afterEach(cleanup);

describe("merge queue", () => {
  test("merges a queued pull request once", async () => {
    const { deps, store, pull, calls } = await fixture();
    const queue = createMergeQueue({ deps });
    deps.mergeQueue = queue;

    const entry = await queue.enqueue("acme/widgets", pull, {
      sub: "user-1",
      login: "octocat",
    });
    expect(entry.state).toBe("queued");

    for (let attempt = 0; attempt < 50; attempt++) {
      await Bun.sleep(5);
      if ((await queue.list("acme/widgets"))[0]?.state === "merged") break;
    }

    const done = (await queue.list("acme/widgets"))[0];
    expect(done?.state).toBe("merged");
    expect(done?.mergeCommit).toBe(MERGED);
    expect((await store.repo("acme/widgets").pulls.get("7"))?.state).toBe("merged");
    expect(calls()).toBe(1);
    queue.stop();
  });

  test("fails instead of merging a head that changed while queued", async () => {
    const { deps, store, pull, calls } = await fixture();
    const queue = createMergeQueue({ deps });
    deps.mergeQueue = queue;

    await queue.enqueue("acme/widgets", pull, { sub: "user-1", login: "octocat" });
    const current = await store.repo("acme/widgets").pulls.get("7");
    if (current) {
      await store
        .repo("acme/widgets")
        .pulls.put(
          { ...current, headSha: "9".repeat(40), version: current.version + 1 },
          current.version,
        );
    }

    for (let attempt = 0; attempt < 50; attempt++) {
      await Bun.sleep(5);
      if ((await queue.list("acme/widgets"))[0]?.state === "failed") break;
    }

    const done = (await queue.list("acme/widgets"))[0];
    expect(done?.state).toBe("failed");
    expect(done?.error).toContain("head branch changed");
    expect((await store.repo("acme/widgets").pulls.get("7"))?.state).toBe("open");
    expect(calls()).toBe(0);
    queue.stop();
  });

  test("removes an entry before the worker starts", async () => {
    const { deps, store, pull, calls } = await fixture();
    const queue = createMergeQueue({ deps });
    await queue.enqueue("acme/widgets", pull, { sub: "user-1", login: "octocat" });
    await queue.remove("acme/widgets", 7);
    expect(await queue.list("acme/widgets")).toEqual([]);
    expect((await store.repo("acme/widgets").pulls.get("7"))?.state).toBe("open");
    expect(calls()).toBe(0);
    queue.stop();
  });
});
