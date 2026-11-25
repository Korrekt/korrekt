import { describe, expect, test } from "bun:test";

import { evaluate, keys, rule, satisfaction } from "./fixtures";

describe("the four rules from the decision", () => {
  test("frontend or lead: one approval from either satisfies the path", () => {
    const frontend = rule({
      id: "frontend",
      pattern: "tofu/frontend/**",
      mode: "path",
      approvers: [
        { kind: "team", subject: "acme/frontend" },
        { kind: "user", subject: "lena" },
      ],
    });

    const both = evaluate(
      [frontend],
      ["tofu/frontend/app.tsx"],
      [satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" })],
    );
    expect(both.satisfied).toBe(true);
    expect(both.requirements).toHaveLength(1);
    expect(both.requirements[0]).toMatchObject({ need: 1, have: 1, satisfied: true });

    const lead = evaluate(
      [frontend],
      ["tofu/frontend/app.tsx"],
      [satisfaction({ approver: "lena", capacity: "rule:frontend", ruleId: "frontend" })],
    );
    expect(lead.satisfied).toBe(true);
  });

  test("backend + lead + optional infosec", () => {
    const rules = [
      rule({
        id: "backend",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/backend" }],
      }),
      rule({
        id: "lead",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "user", subject: "lena" }],
      }),
      rule({
        id: "infosec",
        pattern: "tofu/backend/**",
        mode: "path",
        optional: true,
        approvers: [{ kind: "team", subject: "acme/infosec" }],
      }),
    ];

    const result = evaluate(
      rules,
      ["tofu/backend/main.go"],
      [
        satisfaction({ approver: "bob", capacity: "rule:backend", ruleId: "backend" }),
        satisfaction({ approver: "lena", capacity: "rule:lead", ruleId: "lead" }),
      ],
    );

    expect(result.satisfied).toBe(true);
    expect(keys(result).sort()).toEqual(["rule:backend", "rule:infosec", "rule:lead"]);
    const infosec = result.requirements.find((item) => item.key === "rule:infosec");
    expect(infosec).toMatchObject({ optional: true, blocking: false, satisfied: false, have: 0 });
  });

  test("firewall escalation stacks the parent and its own rule", () => {
    const rules = [
      rule({
        id: "backend",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/backend" }],
      }),
      rule({
        id: "firewall",
        pattern: "tofu/backend/firewall/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/firewall" }],
      }),
    ];
    const changed = ["tofu/backend/firewall/rules.tf"];

    const partial = evaluate(rules, changed, [
      satisfaction({ approver: "bob", capacity: "rule:backend", ruleId: "backend" }),
    ]);
    expect(partial.satisfied).toBe(false);
    expect(keys(partial)).toEqual(["rule:backend", "rule:firewall"]);

    const both = evaluate(rules, changed, [
      satisfaction({ approver: "bob", capacity: "rule:backend", ruleId: "backend" }),
      satisfaction({ approver: "frank", capacity: "rule:firewall", ruleId: "firewall" }),
    ]);
    expect(both.satisfied).toBe(true);
  });

  test("ca exclusive is the only rule for its paths", () => {
    const rules = [
      rule({ id: "floor", mode: "floor", count: 1 }),
      rule({
        id: "backend",
        pattern: "tofu/backend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/backend" }],
      }),
      rule({
        id: "ca",
        pattern: "tofu/ca/**",
        mode: "exclusive",
        count: 2,
        approvers: [{ kind: "team", subject: "acme/ca" }],
      }),
    ];
    const changed = ["tofu/ca/root.crt"];

    const one = evaluate(rules, changed, [
      satisfaction({ approver: "carl", capacity: "rule:ca", ruleId: "ca" }),
    ]);
    expect(one.satisfied).toBe(false);
    expect(keys(one)).toEqual(["floor", "rule:ca"]);
    expect(one.requirements.find((item) => item.key === "rule:ca")).toMatchObject({
      need: 2,
      have: 1,
    });

    const two = evaluate(rules, changed, [
      satisfaction({ approver: "carl", capacity: "rule:ca", ruleId: "ca" }),
      satisfaction({ approver: "cathy", capacity: "rule:ca", ruleId: "ca" }),
    ]);
    expect(two.satisfied).toBe(true);
    expect(two.requirements.find((item) => item.key === "floor")).toMatchObject({ have: 2 });
  });

  test("a frontend lead cannot satisfy both requirements alone", () => {
    const rules = [
      rule({
        id: "frontend",
        pattern: "tofu/frontend/**",
        mode: "path",
        approvers: [{ kind: "team", subject: "acme/frontend" }],
      }),
      rule({
        id: "lead",
        pattern: "tofu/frontend/**",
        mode: "path",
        approvers: [{ kind: "user", subject: "dana" }],
      }),
    ];
    const changed = ["tofu/frontend/app.tsx"];

    // Dana is the frontend lead: one capacity, so the second requirement waits.
    const asFrontend = evaluate(rules, changed, [
      satisfaction({ approver: "dana", capacity: "rule:frontend", ruleId: "frontend" }),
    ]);
    expect(keys(asFrontend).sort()).toEqual(["rule:frontend", "rule:lead"]);
    expect(asFrontend.satisfied).toBe(false);
    const lead = asFrontend.requirements.find((item) => item.key === "rule:lead");
    expect(lead).toMatchObject({ need: 1, have: 0, satisfied: false });

    // Switching capacity moves the approval instead of adding one.
    const asLead = evaluate(rules, changed, [
      satisfaction({ approver: "dana", capacity: "rule:lead", ruleId: "lead" }),
    ]);
    expect(asLead.requirements.find((item) => item.key === "rule:frontend")).toMatchObject({
      have: 0,
    });
    expect(asLead.requirements.find((item) => item.key === "rule:lead")).toMatchObject({
      have: 1,
    });
  });
});
