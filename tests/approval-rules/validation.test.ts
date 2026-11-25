import { describe, expect, test } from "bun:test";

import { validateApprovalRule, validateApprovalRuleSet } from "../../src/policy/approval-rules";
import { TEAMS } from "./fixtures";

describe("validation refuses what cannot work", () => {
  const context = {
    userExists: async (login: string) => login === "lena",
    teamExists: async (id: string) => TEAMS.has(id),
    teamMembers: async (id: string) => TEAMS.get(id)?.members,
  };

  const base = {
    pattern: "tofu/backend/**",
    mode: "path" as const,
    count: 1,
    approvers: [{ kind: "user" as const, subject: "lena" }],
  };

  test("an unknown user or team", async () => {
    const ghost = await validateApprovalRule(
      { ...base, approvers: [{ kind: "user", subject: "nobody" }] },
      context,
    );
    expect(ghost.join(" ")).toContain("No user");

    const missingTeam = await validateApprovalRule(
      { ...base, approvers: [{ kind: "team", subject: "acme/ghosts" }] },
      context,
    );
    expect(missingTeam.join(" ")).toContain("No team");
  });

  test("a count below one", async () => {
    const refusals = await validateApprovalRule({ ...base, count: 0 }, context);
    expect(refusals.join(" ")).toContain("at least one approval");
  });

  test("a pattern that can never match", async () => {
    const refusals = await validateApprovalRule({ ...base, pattern: "../secrets/**" }, context);
    expect(refusals.join(" ")).toContain("cannot match any path");
  });

  test("an exclusive rule that would leave a path uncovered", async () => {
    const gap = await validateApprovalRule(
      { ...base, mode: "exclusive", pattern: "src/*.ts" },
      context,
    );
    expect(gap.join(" ")).toContain("would leave paths");

    const optional = await validateApprovalRule(
      { ...base, mode: "exclusive", optional: true },
      context,
    );
    expect(optional.join(" ")).toContain("cannot be optional");

    const noApprovers = await validateApprovalRule(
      { ...base, mode: "exclusive", approvers: [] },
      context,
    );
    expect(noApprovers.join(" ")).toContain("uncover");
  });

  test("two exclusive rules cannot claim one prefix", async () => {
    const refusals = await validateApprovalRuleSet(
      {
        floor: 1,
        rules: [
          { ...base, mode: "exclusive", pattern: "factory/**" },
          { ...base, mode: "exclusive", pattern: "factory/" },
        ],
      },
      context,
    );
    expect(refusals.join(" ")).toContain("Two exclusive rules");
  });

  test("the floor is a count, and a rule set may be empty", async () => {
    const asRule = await validateApprovalRule({ ...base, mode: "floor" }, context);
    expect(asRule.join(" ")).toContain("floor is a count");

    expect(await validateApprovalRuleSet({ floor: 0, rules: [] }, context)).toEqual([]);
    expect(await validateApprovalRuleSet({ floor: 11, rules: [] }, context)).not.toEqual([]);
  });
});
