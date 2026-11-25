import { afterEach, describe, expect, test } from "bun:test";
import { mergePullRequest } from "../../src/api/v3/pulls";
import type { Actor } from "../../src/store/types";
import { OLD, cleanup, mergeFixture, runs } from "./fixtures";

afterEach(cleanup);

describe("commits Korrekt makes announce themselves", () => {
  test("a merge emits the push as well as the closed pull request, and runs CI once", async () => {
    const { store, deps, pull, of } = await mergeFixture();
    const actor: Actor = { sub: "user-1", login: "octocat", name: "Octo Cat" };

    const merged = await mergePullRequest(deps, "acme/widgets", pull, actor);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;

    const pushes = of("push");
    expect(pushes).toHaveLength(1);
    const data = pushes[0]!.data as {
      ref: string;
      before: string;
      after: string;
      head_commit: { id: string; message: string } | null;
    };
    expect(data.ref).toBe("refs/heads/main");
    expect(data.before).toBe(OLD);
    expect(data.after).toBe(merged.commitId);
    expect(data.head_commit?.id).toBe(merged.commitId);
    // The commit's own message, trailer included, not a second rendering of the title.
    expect(data.head_commit?.message.startsWith("Change a file (#7)")).toBe(true);

    const closed = of("pull_request");
    expect(closed).toHaveLength(1);
    expect(closed[0]!.action).toBe("closed");

    const started = await runs(store, 1);
    await Bun.sleep(50);
    const settled = await store.repo("acme/widgets").runs.list();
    expect(started).toHaveLength(1);
    expect(settled).toHaveLength(1);
    expect(settled[0]!.sha).toBe(merged.commitId);
  });
});
