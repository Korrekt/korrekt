import { describe, expect, test } from "bun:test";

import { BASE, evaluate, keys, rule, satisfaction } from "./fixtures";

describe("fallback, the floor and stale approvals", () => {
  test("the fallback applies only when no path rule matched", () => {
    const rules = [
      rule({
        id: "backend",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/backend" }],
      }),
      rule({
        id: "fallback",
        mode: "fallback",
        approvers: [{ kind: "team", subject: "acme/maintainers" }],
      }),
    ];

    const docs = evaluate(
      rules,
      ["docs/readme.md"],
      [satisfaction({ approver: "mira", capacity: "rule:fallback", ruleId: "fallback" })],
    );
    expect(keys(docs)).toEqual(["rule:fallback"]);
    expect(docs.satisfied).toBe(true);

    const backend = evaluate(rules, ["tofu/backend/main.go"], []);
    expect(keys(backend)).toEqual(["rule:backend"]);
  });

  test("the floor counts the same approvals as the path requirements", () => {
    const rules = [
      rule({ id: "floor", mode: "floor", count: 2 }),
      rule({
        id: "backend",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/backend" }],
      }),
    ];
    const result = evaluate(
      rules,
      ["tofu/backend/main.go"],
      [
        satisfaction({ approver: "bob", capacity: "rule:backend", ruleId: "backend" }),
        satisfaction({ approver: "dana", capacity: "floor" }),
      ],
    );
    expect(result.satisfied).toBe(true);
    expect(result.requirements.find((item) => item.key === "floor")).toMatchObject({
      need: 2,
      have: 2,
    });
  });

  test("an approval from another head does not count when dismissal is on", () => {
    const rules = [
      rule({
        id: "backend",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/backend" }],
      }),
    ];
    const stale = [satisfaction({ approver: "bob", capacity: "rule:backend", headSha: BASE })];
    expect(evaluate(rules, ["tofu/backend/main.go"], stale).satisfied).toBe(false);
    expect(
      evaluate(rules, ["tofu/backend/main.go"], stale, { dismissStale: false }).satisfied,
    ).toBe(true);
  });
});
