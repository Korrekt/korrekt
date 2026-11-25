import { describe, expect, test } from "bun:test";

import { type DispatchDeps } from "../../src/enroute/hooks/dispatch";
import { PROPOSAL_QUOTA } from "../../src/policy/proposals";
import type { ProtectionRecord } from "../../src/store/types";
import { FIRST, MAIN, SECOND, fixture, meta } from "./fixtures";
import { judgementsOf, preReceive, pull } from "./support";

describe("proposal push authorization", () => {
  test("a reader may push its own proposal branch when contributions are on", async () => {
    const { authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    expect(grant.kind).toBe("granted");
    expect(grant.context.length).toBeGreaterThan(0);

    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("a reader is refused when the repository does not accept contributions", async () => {
    const { store, authorizeWrite } = await fixture();
    await store.repositories.put({ ...meta, acceptOutsideContributions: false, version: 2 }, 1);

    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    expect(grant.kind).toBe("denied");
    expect(grant.denial).toBe(2);
  });

  test("another account's proposal branch is refused", async () => {
    const { authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/erin/fix", newObjectId: FIRST },
    ]);

    expect(judgementsOf(answer, "refs/heads/pr/erin/fix")).toBe("REFUSE");
  });

  test("a broad protection rule refuses main but never a proposal branch", async () => {
    const { policy, authorizeWrite, hooks } = await fixture();
    const broad: ProtectionRecord = {
      id: "refs/heads/*",
      pattern: "refs/heads/*",
      allowDirectPush: false,
      blockForce: true,
      blockDelete: true,
      requiredApprovals: 0,
      dismissStale: true,
      requireUpToDate: true,
      version: 1,
    };
    const protectedDeps: DispatchDeps = {
      ...hooks(),
      policy: { ...policy, protections: () => [broad] },
    };
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    const answer = await preReceive(protectedDeps, grant.context, [
      { refname: "refs/heads/main", oldObjectId: MAIN, newObjectId: SECOND },
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    // 0050: the rule is written for the branches a maintainer pushes to, and a proposal
    // branch is not one of them.
    expect(judgementsOf(answer, "refs/heads/main")).toBe("REFUSE");
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("a maintainer may push any proposal branch", async () => {
    const { authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("octocat", ["korrekt:acme:write"]);

    expect(grant.kind).toBe("granted");
    // A writer's grant carries no proposal context: its namespace is not narrowed.
    expect(grant.context.length).toBe(0);

    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST, newObjectId: SECOND },
    ]);
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("no context means no proposal branch", async () => {
    const { hooks } = await fixture();
    const answer = await preReceive(hooks(), new Uint8Array(0), [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);
    // Judged as an ordinary writer: the ref is not protected, so nothing refuses it.
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("a branch over the quota is refused", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const repo = store.repo("acme/widgets");
    for (let number = 1; number <= PROPOSAL_QUOTA; number++) {
      await repo.pulls.put(pull(number, `pr/dana/branch-${number}`), 0);
    }

    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/one-too-many", newObjectId: FIRST },
    ]);

    expect(judgementsOf(answer, "refs/heads/pr/dana/one-too-many")).toBe("REFUSE");
  });

  test("a push that creates two branches is counted twice", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const repo = store.repo("acme/widgets");
    for (let number = 1; number < PROPOSAL_QUOTA; number++) {
      await repo.pulls.put(pull(number, `pr/dana/branch-${number}`), 0);
    }

    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/first", newObjectId: FIRST },
      { refname: "refs/heads/pr/dana/second", newObjectId: SECOND },
    ]);

    expect(judgementsOf(answer, "refs/heads/pr/dana/first")).toBe("ALLOW");
    expect(judgementsOf(answer, "refs/heads/pr/dana/second")).toBe("REFUSE");
  });
});
