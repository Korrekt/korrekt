import { describe, expect, test } from "bun:test";

import { judgeCiPush, parseCiPushPolicy } from "../../src/ci/policy";
import { NEW, OLD, OWN_REPO, claim, policyStore, update } from "./fixtures";

describe("the policy document", () => {
  test("refuses an unknown key rather than guessing what it meant", () => {
    expect(parseCiPushPolicy({ rules: [], allowAnywhere: true })).toBeUndefined();
    expect(
      parseCiPushPolicy({
        rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"], note: "x" }],
      }),
    ).toBeUndefined();
    expect(
      parseCiPushPolicy({ rules: [{ from: "main", to: ["refs/heads/pages"] }] }),
    ).toBeUndefined();
    expect(parseCiPushPolicy({ rules: [{ from: "refs/heads/main", to: [] }] })).toBeUndefined();
    expect(
      parseCiPushPolicy({ rules: [{ from: "refs/heads/*x", to: ["refs/heads/pages"] }] }),
    ).toBeUndefined();
  });

  test("delete and force-push are opt-in", async () => {
    const facts = claim({ ref: "refs/heads/main", refProtected: true });
    const policy = { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] };
    expect(
      judgeCiPush(policy, facts, {
        refname: "refs/heads/pages",
        oldObjectId: OLD,
        newObjectId: NEW,
        force: false,
      }).judgement,
    ).toBe("JUDGEMENT_ALLOW");
    expect(
      judgeCiPush(policy, facts, { refname: "refs/heads/pages", force: false }).judgement,
    ).toBe("JUDGEMENT_REFUSE");
    expect(
      judgeCiPush({ ...policy, allowDelete: true }, facts, {
        refname: "refs/heads/pages",
        force: false,
      }).judgement,
    ).toBe("JUDGEMENT_ALLOW");
    expect(
      judgeCiPush(policy, facts, {
        refname: "refs/heads/pages",
        oldObjectId: OLD,
        newObjectId: NEW,
        force: true,
      }).judgement,
    ).toBe("JUDGEMENT_REFUSE");
    expect(
      judgeCiPush({ ...policy, allowForce: true }, facts, {
        refname: "refs/heads/pages",
        oldObjectId: OLD,
        newObjectId: NEW,
        force: true,
      }).judgement,
    ).toBe("JUDGEMENT_ALLOW");
  });

  test("requireProtected uses the state bound into the capability", async () => {
    const policy = {
      rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"], requireProtected: true }],
    };
    expect(
      judgeCiPush(
        policy,
        claim({ ref: "refs/heads/main", refProtected: true }),
        update("refs/heads/pages"),
      ).judgement,
    ).toBe("JUDGEMENT_ALLOW");
    expect(
      judgeCiPush(
        policy,
        claim({ ref: "refs/heads/main", refProtected: false }),
        update("refs/heads/pages"),
      ).judgement,
    ).toBe("JUDGEMENT_REFUSE");
  });

  test("the store is compare-and-set, and removing a policy returns to deny-all", async () => {
    const { driver, policies } = await policyStore();
    const created = await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    expect(created.version).toBe(1);
    await expect(policies.put(OWN_REPO, { rules: [] }, 0)).rejects.toThrow();

    const updated = await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages/*"] }], allowDelete: true },
      1,
    );
    expect(updated.version).toBe(2);
    expect(await policies.get(OWN_REPO)).toEqual({
      rules: [{ from: "refs/heads/main", to: ["refs/heads/pages/*"] }],
      allowDelete: true,
    });

    await policies.delete(OWN_REPO, 2);
    expect(await policies.get(OWN_REPO)).toBeUndefined();
    driver.close();
  });
});
