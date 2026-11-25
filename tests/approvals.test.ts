import { describe, expect, test } from "bun:test";

import { activeReviewHolds, evaluateApprovals } from "../src/policy/approvals";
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

describe("activeReviewHolds (0076)", () => {
  function verdict(
    login: string,
    state: ReviewRecord["state"],
    overrides: Partial<ReviewRecord> = {},
  ): ReviewRecord {
    return {
      ...review(login, HEAD, state === "commented" ? "approved" : state),
      state,
      ...overrides,
    };
  }

  test("a change of heart replaces the older verdict", () => {
    const holds = activeReviewHolds({
      pull,
      reviews: [
        verdict("alice", "changes_requested", { submittedAt: NOW }),
        verdict("alice", "approved", { submittedAt: NOW + 1 }),
      ],
    });
    expect(holds).toEqual([]);
  });

  test("a request after an approval is a hold", () => {
    const holds = activeReviewHolds({
      pull,
      reviews: [
        verdict("alice", "approved", { submittedAt: NOW }),
        verdict("alice", "changes_requested", { submittedAt: NOW + 1 }),
      ],
    });
    expect(holds.map((hold) => hold.login)).toEqual(["alice"]);
  });

  test("a comment does not replace a request for changes", () => {
    const holds = activeReviewHolds({
      pull,
      reviews: [
        verdict("alice", "changes_requested", { submittedAt: NOW }),
        verdict("alice", "commented", { submittedAt: NOW + 1 }),
      ],
    });
    expect(holds.map((hold) => hold.login)).toEqual(["alice"]);
  });

  test("a dismissal ends the hold and does not revive the earlier approval", () => {
    const holds = activeReviewHolds({
      pull,
      reviews: [
        verdict("alice", "approved", { submittedAt: NOW, id: "review-1" }),
        verdict("alice", "changes_requested", {
          submittedAt: NOW + 1,
          id: "review-2",
          dismissedAt: NOW + 2,
          dismissedBy: { sub: "user-octocat", login: "octocat" },
          dismissalMessage: "fixed by the follow-up",
        }),
      ],
    });
    expect(holds).toEqual([]);
  });

  test("the author's own request for changes is not a hold", () => {
    const holds = activeReviewHolds({
      pull,
      reviews: [verdict("octocat", "changes_requested")],
    });
    expect(holds).toEqual([]);
  });

  test("a push does not clear the hold", () => {
    // 0037 carries the floor's approvals across a push; a hold that cleared there would
    // merge an unreviewed commit on an approval written against its predecessor.
    const holds = activeReviewHolds({
      pull: { ...pull, headSha: "b".repeat(40) },
      reviews: [verdict("alice", "changes_requested", { commitId: HEAD })],
    });
    expect(holds.map((hold) => hold.login)).toEqual(["alice"]);
  });
});
