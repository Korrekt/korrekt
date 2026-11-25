import { describe, expect, test } from "bun:test";

import { PROPOSAL_IDLE_SECONDS } from "../../src/policy/proposals";
import type { PullRecord } from "../../src/store/types";
import { FIRST, MAIN, NOW, SECOND, fixture } from "./fixtures";
import { postMessages, postReceive, pull } from "./support";

describe("proposal lifecycle on post_receive", () => {
  test("the first push opens a draft pull request and a later push keeps it a draft", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    const created = await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);
    expect(postMessages(created).join("\n")).toContain("(draft)");

    let pulls = await store.repo("acme/widgets").pulls.list();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      number: 1,
      state: "open",
      draft: true,
      title: "Fix the widget",
      headRef: "pr/dana/fix",
      headSha: FIRST,
      baseRef: "main",
      baseSha: MAIN,
    });
    expect(pulls[0]?.author.login).toBe("dana");

    const later = NOW + 600;
    await postReceive(hooks(later), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST, newObjectId: SECOND },
    ]);

    pulls = await store.repo("acme/widgets").pulls.list();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]?.draft).toBe(true);
    expect(pulls[0]?.headSha).toBe(SECOND);
    expect(pulls[0]?.lastPushAt).toBe(later);
  });

  test("a promoted proposal stays promoted across a push", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    const repo = store.repo("acme/widgets");
    const created = (await repo.pulls.list())[0] as PullRecord;
    await repo.pulls.put(
      { ...created, draft: false, version: created.version + 1 },
      created.version,
    );

    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST, newObjectId: SECOND },
    ]);

    expect((await repo.pulls.list())[0]?.draft).toBe(false);
  });

  test("deleting the branch closes the pull request", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST },
    ]);

    const pulls = await store.repo("acme/widgets").pulls.list();
    expect(pulls[0]?.state).toBe("closed");
    expect(pulls[0]?.closedAt).toBe(NOW);
  });

  test("an idle branch with no open pull request is deleted", async () => {
    const { store, enroute, hooks } = await fixture();
    const repo = store.repo("acme/widgets");
    const stale: PullRecord = {
      ...pull(1, "pr/dana/stale", "closed"),
      closedAt: NOW - PROPOSAL_IDLE_SECONDS - 60,
      lastPushAt: NOW - PROPOSAL_IDLE_SECONDS - 60,
    };
    await repo.pulls.put(stale, 0);
    enroute.refs.set("refs/heads/pr/dana/stale", FIRST);

    // Any push to a repository holding proposals runs the sweep.
    await postReceive(hooks(), new Uint8Array(0), [
      { refname: "refs/heads/main", oldObjectId: MAIN, newObjectId: SECOND },
    ]);

    expect(enroute.refs.has("refs/heads/pr/dana/stale")).toBe(false);
    expect(enroute.updates).toContainEqual({
      refname: "refs/heads/pr/dana/stale",
      oldObjectId: FIRST,
    });
  });

  test("a live proposal is not expired", async () => {
    const { store, enroute, hooks } = await fixture();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/live"), 0);
    enroute.refs.set("refs/heads/pr/dana/live", FIRST);
    enroute.refs.set("refs/heads/pr/dana/open", FIRST);
    await store.repo("acme/widgets").pulls.put(pull(2, "pr/dana/open"), 0);

    await postReceive(hooks(), new Uint8Array(0), [
      { refname: "refs/heads/main", oldObjectId: MAIN, newObjectId: SECOND },
    ]);

    expect(enroute.refs.has("refs/heads/pr/dana/live")).toBe(true);
  });
});
