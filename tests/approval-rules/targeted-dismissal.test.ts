import { describe, expect, test } from "bun:test";

import {
  dismissOnPush,
  type ApprovalRule,
  type ApprovalRuleStore,
  type ApprovalSatisfaction,
} from "../../src/policy/approval-rules";
import type { PullRecord } from "../../src/store/types";
import { BASE, HEAD, NOW, jsonlStore, rule, satisfaction } from "./fixtures";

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
