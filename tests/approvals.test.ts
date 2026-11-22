import { describe, expect, test } from "bun:test";

import { evaluateApprovals } from "../src/policy/approvals";
import type { ProtectionRecord, ReviewRecord, TeamRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const HEAD = "a".repeat(40);

const pull = {
  number: 7,
  author: { sub: "user-1", login: "octocat" },
  headSha: HEAD,
};

function review(
  login: string,
  commitId = HEAD,
  state: "approved" | "changes_requested" = "approved",
): ReviewRecord {
  return {
    id: `review-${login}`,
    version: 1,
    pullNumber: 7,
    author: { sub: `user-${login}`, login },
    state,
    body: "",
    commitId,
    submittedAt: NOW,
  };
}

function team(slug: string, members: string[]): TeamRecord {
  return {
    id: `acme/${slug}`,
    version: 1,
    group: "acme",
    slug,
    name: slug,
    description: "",
    members,
    maintainers: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const teams = new Map<string, TeamRecord>([
  ["acme/core", team("core", ["alice", "bob"])],
  ["acme/security", team("security", ["carol"])],
]);

const lookup = (id: string) => teams.get(id);

function rule(overrides: Partial<ProtectionRecord> = {}): ProtectionRecord {
  return {
    id: "refs/heads/main",
    version: 1,
    pattern: "refs/heads/main",
    allowDirectPush: false,
    blockForce: true,
    blockDelete: true,
    requiredApprovals: 0,
    dismissStale: true,
    requireUpToDate: true,
    ...overrides,
  };
}

describe("evaluateApprovals", () => {
  test("no rule means nothing to satisfy", async () => {
    const result = await evaluateApprovals({ rule: undefined, pull, reviews: [] });
    expect(result.satisfied).toBe(true);
    expect(result.requirements).toEqual([]);
  });

  test("the author's own approval never counts", async () => {
    const result = await evaluateApprovals({
      rule: rule({ requiredApprovals: 1 }),
      pull,
      reviews: [review("octocat")],
    });
    expect(result.satisfied).toBe(false);
    expect(result.requirements[0]?.have).toBe(0);
  });

  test("a stale approval is dropped only when the rule dismisses stale reviews", async () => {
    const stale = review("alice", "b".repeat(40));

    const dismissed = await evaluateApprovals({
      rule: rule({ requiredApprovals: 1, dismissStale: true }),
      pull,
      reviews: [stale],
    });
    expect(dismissed.satisfied).toBe(false);

    const kept = await evaluateApprovals({
      rule: rule({ requiredApprovals: 1, dismissStale: false }),
      pull,
      reviews: [stale],
    });
    expect(kept.satisfied).toBe(true);
  });

  test("one team's approvals never satisfy another team's rule", async () => {
    const result = await evaluateApprovals({
      rule: rule({
        requiredApprovals: 1,
        dismissStale: false,
        approvalRules: [
          { teams: ["acme/core"], minApprovals: 1 },
          { teams: ["acme/security"], minApprovals: 1 },
        ],
      }),
      pull,
      reviews: [review("alice"), review("bob")],
      team: lookup,
    });

    expect(result.satisfied).toBe(false);
    expect(result.requirements.map((item) => item.satisfied)).toEqual([true, true, false]);
    expect(result.message).toContain("@acme/security");
  });

  test("one approval from each team satisfies the rule", async () => {
    const result = await evaluateApprovals({
      rule: rule({
        requiredApprovals: 1,
        dismissStale: false,
        approvalRules: [
          { teams: ["acme/core"], minApprovals: 1 },
          { teams: ["acme/security"], minApprovals: 1 },
        ],
      }),
      pull,
      reviews: [review("alice"), review("carol")],
      team: lookup,
    });

    expect(result.satisfied).toBe(true);
    expect(result.message).toBe("Ready to merge");
  });

  test("a rule naming a team that no longer exists blocks the merge", async () => {
    const result = await evaluateApprovals({
      rule: rule({ approvalRules: [{ teams: ["acme/gone"], minApprovals: 1 }] }),
      pull,
      reviews: [review("alice"), review("bob"), review("carol")],
      team: lookup,
    });

    expect(result.satisfied).toBe(false);
    expect(result.requirements[0]?.label).toContain("team missing");
  });

  test("a rule may accept any of several teams", async () => {
    const result = await evaluateApprovals({
      rule: rule({ approvalRules: [{ teams: ["acme/core", "acme/security"], minApprovals: 1 }] }),
      pull,
      reviews: [review("carol")],
      team: lookup,
    });

    expect(result.satisfied).toBe(true);
  });

  test("a changes-requested review is not an approval", async () => {
    const result = await evaluateApprovals({
      rule: rule({ requiredApprovals: 1 }),
      pull,
      reviews: [review("alice", HEAD, "changes_requested")],
    });
    expect(result.satisfied).toBe(false);
  });
});
