import { describe, expect, test } from "bun:test";

import { capabilityActor } from "../../src/ci/capability";
import { encodePreReceiveResponse } from "../../src/enroute/hooks/codec";
import {
  OTHER_REPO,
  OWN_REPO,
  claim,
  create,
  policyStore,
  preReceive,
  pushDeps,
  update,
} from "./fixtures";

describe("a CI push meets branch protection and the policy (0046)", () => {
  test("a job on main publishes pages; a job on a branch may not", async () => {
    const { driver, policies } = await policyStore();
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );

    const deps = pushDeps(policies);
    const onMain = capabilityActor(claim({ ref: "refs/heads/main", refProtected: true }));
    const onBranch = capabilityActor(
      claim({ ref: "refs/heads/feature/x", refProtected: false, job: "job-2", jobName: "test" }),
    );

    expect(await preReceive(onMain, [create("refs/heads/pages")], deps)).toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );

    expect(await preReceive(onBranch, [create("refs/heads/pages")], deps)).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });

  test("a policy that does not name the target refuses it, including main", async () => {
    const { driver, policies } = await policyStore();
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    const deps = pushDeps(policies);
    const onMain = capabilityActor(claim({ ref: "refs/heads/main" }));

    const answer = await preReceive(onMain, [update("refs/heads/main")], deps);
    expect(answer).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/main", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });

  test("branch protection still decides first: CI is not a bypass", async () => {
    const { driver, policies } = await policyStore();
    // The policy would allow this target; protection refuses the ref. Protection wins.
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    const deps = pushDeps(policies, () => [
      {
        id: "pages",
        pattern: "refs/heads/pages",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: true,
        requireUpToDate: true,
        version: 1,
      },
    ]);
    const onMain = capabilityActor(claim({ ref: "refs/heads/main" }));

    expect(await preReceive(onMain, [update("refs/heads/pages")], deps)).toEqual(
      encodePreReceiveResponse([
        {
          refname: "refs/heads/pages",
          judgement: "JUDGEMENT_REFUSE",
          reason: "refs/heads/pages is protected: open a pull request",
        },
      ]),
    );
    driver.close();
  });

  test("no policy is deny-all, and a person's push is untouched", async () => {
    const { driver, policies } = await policyStore();
    const onMain = capabilityActor(claim({ ref: "refs/heads/main" }));

    // Wired store, no row: deny-all.
    expect(await preReceive(onMain, [create("refs/heads/pages")], pushDeps(policies))).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    // No store wired at all: still deny-all.
    expect(await preReceive(onMain, [create("refs/heads/pages")], pushDeps(undefined))).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    // A person pushing the same ref is judged by branch protection alone.
    expect(await preReceive("user-1", [create("refs/heads/pages")], pushDeps(policies))).toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });

  test("another repository's capability cannot push here", async () => {
    const { driver, policies } = await policyStore();
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    const foreign = capabilityActor(claim({ repo: OTHER_REPO }));
    expect(await preReceive(foreign, [create("refs/heads/pages")], pushDeps(policies))).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });
});
