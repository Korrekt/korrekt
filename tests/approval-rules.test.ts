import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

import { registerApprovalRuleRoutes, type ApprovalRuleDeps } from "../src/api/v3/approval-rules";
import type { ApiDeps, ApiEnv } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { approvalRefusal } from "../src/policy/merge";
import {
  createApprovalRuleStore,
  dismissOnPush,
  evaluateApprovalRules,
  patternIsClosing,
  patternIsImpossible,
  patternMatches,
  validateApprovalRule,
  validateApprovalRuleSet,
  type ApprovalRule,
  type ApprovalRuleStore,
  type ApprovalSatisfaction,
  type EvaluateOptions,
} from "../src/policy/approval-rules";
import { loadMigrations, migrate } from "../src/store/migrate";
import { sqliteDriver } from "../src/store/sql";
import { createJsonlStore } from "../src/store/store";
import type { PullRecord, Store, TeamRecord, UserRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function jsonlStore(): Store {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-approvals-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

function team(id: string, members: string[]): TeamRecord {
  const [group = "", slug = ""] = id.split("/");
  return {
    id,
    version: 1,
    group,
    slug,
    name: slug || id,
    description: "",
    members,
    maintainers: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const TEAMS = new Map<string, TeamRecord>([
  ["acme/frontend", team("acme/frontend", ["alice", "dana"])],
  ["acme/backend", team("acme/backend", ["bob", "dana"])],
  ["acme/firewall", team("acme/firewall", ["frank"])],
  ["acme/infosec", team("acme/infosec", ["carol"])],
  ["acme/ca", team("acme/ca", ["carl", "cathy"])],
  ["acme/maintainers", team("acme/maintainers", ["mira"])],
]);

const lookupTeam = (id: string) => TEAMS.get(id);

let sequence = 0;
function rule(overrides: Partial<ApprovalRule> & Pick<ApprovalRule, "mode">): ApprovalRule {
  sequence += 1;
  return {
    id: overrides.id ?? `rule-${sequence}`,
    scope: "acme/widgets",
    pattern: "",
    count: 1,
    optional: false,
    approvers: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
    mode: overrides.mode,
  };
}

function satisfaction(
  overrides: Partial<ApprovalSatisfaction> & Pick<ApprovalSatisfaction, "capacity">,
): ApprovalSatisfaction {
  return {
    scope: "acme/widgets",
    pullNumber: 7,
    approver: "alice",
    headSha: HEAD,
    satisfiedAt: NOW,
    ...overrides,
    capacity: overrides.capacity,
  };
}

function evaluate(
  rules: ApprovalRule[],
  changedPaths: string[],
  satisfactions: ApprovalSatisfaction[],
  extra: Partial<EvaluateOptions> = {},
) {
  return evaluateApprovalRules({
    rules,
    changedPaths,
    satisfactions,
    headSha: HEAD,
    team: lookupTeam,
    ...extra,
  });
}

function keys(evaluation: { requirements: Array<{ key: string }> }): string[] {
  return evaluation.requirements.map((requirement) => requirement.key);
}

describe("path patterns", () => {
  test("a bare directory names everything beneath it", () => {
    expect(patternMatches("tofu/frontend", "tofu/frontend/app.tsx")).toBe(true);
    expect(patternMatches("tofu/frontend", "tofu/backend/main.go")).toBe(false);
  });

  test("** crosses directories and * does not", () => {
    expect(patternMatches("tofu/**", "tofu/backend/firewall/rules.tf")).toBe(true);
    expect(patternMatches("tofu/*", "tofu/backend/firewall/rules.tf")).toBe(false);
    expect(patternMatches("**/*.ts", "src/a/b.ts")).toBe(true);
    expect(patternMatches("**/*.ts", "root.ts")).toBe(true);
  });

  test("an impossible pattern and an exclusive gap are both recognisable", () => {
    expect(patternIsImpossible("../secrets/**")).toBe(true);
    expect(patternIsImpossible("src//**")).toBe(false); // normalised, not impossible
    expect(patternIsImpossible("src/**/../**")).toBe(true);
    expect(patternIsImpossible("tofu/backend/**")).toBe(false);

    expect(patternIsClosing("factory/**")).toBe(true);
    expect(patternIsClosing("factory")).toBe(true);
    expect(patternIsClosing("src/*.ts")).toBe(false);
    expect(patternIsClosing("src/**.ts")).toBe(false);
  });
});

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

describe("targeted dismissal", () => {
  function memoryStore(seed: ApprovalSatisfaction[]): ApprovalRuleStore {
    const satisfactions = [...seed];
    let rules: ApprovalRule[] = [];
    return {
      async loadRules() {
        return rules;
      },
      async replaceRules(_scope, input) {
        rules = input.rules.map((draft, index) =>
          rule({ ...draft, id: draft.id ?? `stored-${index}`, mode: draft.mode }),
        );
        return rules;
      },
      async deleteRules() {
        rules = [];
      },
      async listSatisfactions() {
        return [...satisfactions];
      },
      async putSatisfaction(row) {
        const index = satisfactions.findIndex(
          (candidate) =>
            candidate.scope === row.scope &&
            candidate.pullNumber === row.pullNumber &&
            candidate.approver === row.approver,
        );
        if (index === -1) satisfactions.push(row);
        else satisfactions[index] = row;
      },
      async deleteSatisfaction(scope, pullNumber, approver) {
        const index = satisfactions.findIndex(
          (candidate) =>
            candidate.scope === scope &&
            candidate.pullNumber === pullNumber &&
            candidate.approver === approver,
        );
        if (index >= 0) satisfactions.splice(index, 1);
      },
      async dismissSatisfactions(_scope, _pull, capacities) {
        const wanted = new Set(capacities);
        const before = satisfactions.length;
        for (let index = satisfactions.length - 1; index >= 0; index -= 1) {
          const candidate = satisfactions[index];
          if (candidate && wanted.has(candidate.capacity)) satisfactions.splice(index, 1);
        }
        return before - satisfactions.length;
      },
      async carrySatisfactions(_scope, _pull, headSha) {
        let changed = 0;
        for (const candidate of satisfactions) {
          if (candidate.headSha !== headSha) {
            candidate.headSha = headSha;
            changed += 1;
          }
        }
        return changed;
      },
    };
  }

  const pull: PullRecord = {
    id: "7",
    version: 1,
    number: 7,
    title: "Change",
    body: "",
    state: "open",
    draft: false,
    author: { sub: "user-1", login: "octocat" },
    headRef: "feature",
    headSha: HEAD,
    baseRef: "main",
    baseSha: BASE,
    createdAt: NOW,
    updatedAt: NOW,
  };

  test("only the requirements whose paths changed are dismissed", async () => {
    const store = memoryStore([
      satisfaction({
        approver: "bob",
        capacity: "rule:backend",
        ruleId: "backend",
        headSha: BASE,
      }),
      satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" }),
    ]);
    const rules = await store.replaceRules("acme/widgets", {
      floor: 0,
      rules: [
        {
          id: "backend",
          pattern: "tofu/backend/**",
          mode: "path",
          count: 1,
          approvers: [{ kind: "team", subject: "acme/backend" }],
        },
        {
          id: "frontend",
          pattern: "tofu/frontend/**",
          mode: "path",
          count: 1,
          approvers: [{ kind: "team", subject: "acme/frontend" }],
        },
      ],
    });
    expect(rules).toHaveLength(2);

    const deps = {
      enroute: {
        async findMergeBases() {
          return { baseCommitIds: [BASE] };
        },
        async diffCommit() {
          return { changes: [{ path: "tofu/frontend/app.tsx" }], truncated: false };
        },
      },
      store: jsonlStore(),
      approvalRules: store,
    };

    const dismissed = await dismissOnPush(deps, "acme/widgets", pull, BASE, HEAD);
    expect(dismissed).toBe(1);
    const left = await store.listSatisfactions("acme/widgets", 7);
    expect(left.map((row) => row.approver)).toEqual(["bob"]);
    // The untouched approval follows the head; otherwise every push resets it.
    expect(left[0]?.headSha).toBe(HEAD);
  });

  test("a truncated diff dismisses every path requirement", async () => {
    const store = memoryStore([
      satisfaction({ approver: "bob", capacity: "rule:backend", ruleId: "backend" }),
      satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" }),
    ]);
    await store.replaceRules("acme/widgets", {
      floor: 0,
      rules: [
        {
          id: "backend",
          pattern: "tofu/backend/**",
          mode: "path",
          count: 1,
          approvers: [{ kind: "team", subject: "acme/backend" }],
        },
        {
          id: "frontend",
          pattern: "tofu/frontend/**",
          mode: "path",
          count: 1,
          approvers: [{ kind: "team", subject: "acme/frontend" }],
        },
      ],
    });

    const deps = {
      enroute: {
        async findMergeBases() {
          return { baseCommitIds: [BASE] };
        },
        async diffCommit() {
          return { changes: [], truncated: true };
        },
      },
      store: jsonlStore(),
      approvalRules: store,
    };

    expect(await dismissOnPush(deps, "acme/widgets", pull, BASE, HEAD)).toBe(2);
    expect(await store.listSatisfactions("acme/widgets", 7)).toEqual([]);
  });
});

describe("the SQL store", () => {
  async function harness() {
    const driver = sqliteDriver();
    // Only this track's migrations: other tracks add their own numbered files and
    // the parent raises the schema version after merging them.
    const migrations = loadMigrations().filter((migration) => migration.version <= 2);
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: 2,
      migrations,
      waitMs: 100,
    });
    const store = createApprovalRuleStore({ driver, now: () => NOW });
    return { driver, store };
  }

  test("round-trips rules, approvers and moves a capacity", async () => {
    const { driver, store } = await harness();
    try {
      const written = await store.replaceRules("acme/widgets", {
        floor: 2,
        rules: [
          {
            id: "frontend",
            pattern: "tofu/frontend",
            mode: "path",
            count: 1,
            approvers: [
              { kind: "team", subject: "acme/frontend" },
              { kind: "user", subject: "lena" },
            ],
          },
        ],
      });

      expect(written).toHaveLength(2);
      expect(written.find((item) => item.mode === "floor")?.count).toBe(2);
      const frontend = written.find((item) => item.id === "frontend");
      expect(frontend).toMatchObject({ pattern: "tofu/frontend", count: 1 });
      expect(frontend?.approvers).toHaveLength(2);

      await store.putSatisfaction(
        satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" }),
      );
      await store.putSatisfaction(
        satisfaction({ approver: "alice", capacity: "floor", ruleId: undefined }),
      );
      const rows = await store.listSatisfactions("acme/widgets", 7);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ approver: "alice", capacity: "floor" });

      expect(await store.dismissSatisfactions("acme/widgets", 7, ["rule:frontend"])).toBe(0);
      await store.putSatisfaction(
        satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" }),
      );
      expect(await store.dismissSatisfactions("acme/widgets", 7, ["rule:frontend"])).toBe(1);
      expect(await store.listSatisfactions("acme/widgets", 7)).toEqual([]);

      await store.putSatisfaction(
        satisfaction({
          approver: "carl",
          capacity: "rule:frontend",
          ruleId: "frontend",
          headSha: BASE,
        }),
      );
      expect(await store.carrySatisfactions("acme/widgets", 7, HEAD)).toBe(1);
      expect((await store.listSatisfactions("acme/widgets", 7))[0]?.headSha).toBe(HEAD);

      await store.deleteRules("acme/widgets");
      expect(await store.loadRules("acme/widgets")).toEqual([]);
    } finally {
      driver.close();
    }
  });
});

describe("the REST surface", () => {
  function claims(login: string) {
    return {
      sub: `user-${login}`,
      login,
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: `j-${login}`,
    };
  }

  async function harness() {
    const driver = sqliteDriver();
    const migrations = loadMigrations().filter((migration) => migration.version <= 2);
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: 2,
      migrations,
      waitMs: 100,
    });
    const approvalRules = createApprovalRuleStore({ driver, now: () => NOW });

    const store = jsonlStore();
    await store.users.put(
      { id: "alice", version: 1, login: "alice", updatedAt: NOW } as UserRecord,
      0,
    );
    await store.teams.put(TEAMS.get("acme/frontend")!, 0);
    const repo = store.repo("acme/widgets");
    await repo.pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: HEAD,
        baseRef: "main",
        baseSha: BASE,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const deps: ApprovalRuleDeps = {
      enroute: {
        async getRepository(key: string) {
          return {
            key,
            defaultBranch: "refs/heads/main",
            lastPush: NOW,
            objectFormat: "sha1" as const,
          };
        },
        async findMergeBases() {
          return { baseCommitIds: [BASE] };
        },
        async diffCommit() {
          return { changes: [{ path: "tofu/frontend/app.tsx" }], truncated: false };
        },
      } as unknown as EnrouteClient,
      store,
      registry: {
        ready: () => true,
        has: () => true,
        keys: () => ["acme/widgets"],
        refresh: async () => {},
        start: () => {},
        stop: () => {},
        noteCreated: () => {},
        noteDeleted: () => {},
        lastError: () => undefined,
      },
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://api.github.localhost",
      ghesVersion: "3.13.0",
      tokenSecret: "test-secret",
      now: () => NOW,
      approvalRules,
    };

    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      c.set("claims", claims("alice"));
      c.set("access", {
        login: "alice",
        admin: true,
        writes: new Set<string>(),
        adminGroups: new Set<string>(),
        reads: new Set<string>(),
        repoWrites: new Set<string>(),
        repoAdmins: new Set<string>(),
        repoReads: new Set<string>(),
      });
      await next();
    });
    registerApprovalRuleRoutes(api, deps);

    return { api, store, approvalRules, close: () => driver.close() };
  }

  test("PUT validates, GET projects and DELETE clears", async () => {
    const { api, close } = await harness();
    try {
      const refused = await api.request("/repos/acme/widgets/approval-rules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          floor: 1,
          rules: [
            {
              pattern: "tofu/backend/**",
              mode: "path",
              count: 1,
              approvers: [{ kind: "team", subject: "acme/ghosts" }],
            },
          ],
        }),
      });
      expect(refused.status).toBe(422);
      expect(await refused.text()).toContain("No team");

      const written = await api.request("/repos/acme/widgets/approval-rules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          floor: 2,
          rules: [
            {
              pattern: "tofu/frontend/**",
              mode: "path",
              count: 1,
              approvers: [{ kind: "team", subject: "acme/frontend" }],
            },
          ],
        }),
      });
      expect(written.status).toBe(200);
      const body = (await written.json()) as any;
      expect(body.floor).toBe(2);
      expect(body.required_approving_review_count).toBe(2);
      expect(body.require_code_owner_reviews).toBe(true);
      expect(body.rules).toHaveLength(1);

      const read = await api.request("/repos/acme/widgets/approval-rules");
      expect(read.status).toBe(200);
      expect(((await read.json()) as any).rules[0].capacity).toBe(body.rules[0].capacity);

      const removed = await api.request("/repos/acme/widgets/approval-rules", {
        method: "DELETE",
      });
      expect(removed.status).toBe(204);
      const empty = (await (await api.request("/repos/acme/widgets/approval-rules")).json()) as any;
      expect(empty.floor).toBe(0);
    } finally {
      close();
    }
  });

  test("the requirements endpoint names what the viewer can approve as", async () => {
    const { api, approvalRules, close } = await harness();
    try {
      const written = (await (
        await api.request("/repos/acme/widgets/approval-rules", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            floor: 1,
            rules: [
              {
                pattern: "tofu/frontend/**",
                mode: "path",
                count: 1,
                approvers: [{ kind: "team", subject: "acme/frontend" }],
              },
            ],
          }),
        })
      ).json()) as any;

      const requirement = await api.request("/repos/acme/widgets/pulls/1/requirements");
      expect(requirement.status).toBe(200);
      const before = (await requirement.json()) as any;
      expect(before.configured).toBe(true);
      expect(before.satisfied).toBe(false);
      expect(before.changed_paths).toContain("tofu/frontend/app.tsx");
      const frontend = before.requirements.find(
        (item: any) => item.capacity === written.rules[0].capacity,
      );
      expect(frontend).toMatchObject({ need: 1, have: 0, viewer_can_approve_as: true });

      // Alice approves as frontend; the floor counts the same person (0036).
      await approvalRules.putSatisfaction({
        scope: "acme/widgets",
        pullNumber: 1,
        ruleId: written.rules[0].id,
        approver: "alice",
        capacity: written.rules[0].capacity,
        headSha: HEAD,
        satisfiedAt: NOW,
      });

      const after = (await (
        await api.request("/repos/acme/widgets/pulls/1/requirements")
      ).json()) as any;
      expect(after.satisfied).toBe(true);
      expect(after.requirements.find((item: any) => item.key === "floor")).toMatchObject({
        have: 1,
      });
    } finally {
      close();
    }
  });
});

describe("the merge gate's shared refusal", () => {
  test("an unmet evaluation becomes the same 405 sentence everywhere", () => {
    const evaluation = evaluate(
      [
        rule({
          id: "backend",
          pattern: "tofu/backend/**",
          mode: "path",
          approvers: [{ kind: "team", subject: "acme/backend" }],
        }),
      ],
      ["tofu/backend/main.go"],
      [],
    );
    const refusal = approvalRefusal(evaluation);
    expect(refusal?.status).toBe(405);
    expect(refusal?.message).toBe(evaluation.message);
    expect(approvalRefusal({ satisfied: true, message: "Ready" })).toBeUndefined();
    expect(approvalRefusal(undefined)).toBeUndefined();
  });
});
