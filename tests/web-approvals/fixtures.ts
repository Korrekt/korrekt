import { afterEach } from "bun:test";

import { rmSync } from "node:fs";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { EnrouteRepository } from "../../src/enroute/api/repository";
import { EnrouteError } from "../../src/enroute/grpc/status";
import type {
  ApprovalRule,
  ApprovalRuleStore,
  ApprovalSatisfaction,
} from "../../src/policy/approval-rules";
import type { RepositoryMeta, TeamRecord, UserRecord } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const BASE = "a".repeat(40);
export const HEAD = "b".repeat(40);

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function user(login: string): UserRecord {
  return { id: login, login, version: 1, updatedAt: NOW };
}

export function team(id: string, name: string, members: string[]): TeamRecord {
  const [group = "", slug = ""] = id.split("/");
  return {
    id,
    version: 1,
    group,
    slug,
    name,
    description: "",
    members,
    maintainers: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/**
 * The approval store, in memory.
 *
 * The web tier must reach rules through the API, and the API derives its store from the
 * deployment; injecting one keeps these tests about what a page renders rather than about
 * SQL. Its semantics are the contract the SQL store implements: replace the whole set,
 * one satisfaction per person per pull.
 */
export function memoryApprovalStore(): ApprovalRuleStore {
  const sets = new Map<string, ApprovalRule[]>();
  const satisfactions: ApprovalSatisfaction[] = [];
  let sequence = 0;

  const loadRules = async (scope: string): Promise<ApprovalRule[]> =>
    (sets.get(scope) ?? []).map((rule) => ({
      ...rule,
      approvers: rule.approvers.map((approver) => ({ ...approver })),
    }));

  return {
    loadRules,
    async replaceRules(scope, input) {
      const rules: ApprovalRule[] = [];
      if (input.floor > 0) {
        rules.push({
          id: "floor",
          scope,
          pattern: "",
          mode: "floor",
          count: input.floor,
          optional: false,
          approvers: [],
          createdAt: NOW,
          updatedAt: NOW,
        });
      }
      for (const draft of input.rules) {
        sequence += 1;
        rules.push({
          id: draft.id ?? `rule-${sequence}`,
          scope,
          pattern: draft.pattern,
          mode: draft.mode,
          count: draft.count,
          optional: draft.optional === true,
          ...(draft.label ? { label: draft.label } : {}),
          approvers: draft.approvers.map((approver) => ({ ...approver })),
          createdAt: NOW,
          updatedAt: NOW,
        });
      }
      sets.set(scope, rules);
      return loadRules(scope);
    },
    async deleteRules(scope) {
      sets.delete(scope);
    },
    async listSatisfactions(scope, pullNumber) {
      return satisfactions
        .filter((row) => row.scope === scope && row.pullNumber === pullNumber)
        .map((row) => ({ ...row }));
    },
    async putSatisfaction(satisfaction) {
      const index = satisfactions.findIndex(
        (row) =>
          row.scope === satisfaction.scope &&
          row.pullNumber === satisfaction.pullNumber &&
          row.approver === satisfaction.approver,
      );
      if (index >= 0) satisfactions.splice(index, 1);
      satisfactions.push({ ...satisfaction });
    },
    async deleteSatisfaction(scope, pullNumber, approver) {
      const index = satisfactions.findIndex(
        (row) => row.scope === scope && row.pullNumber === pullNumber && row.approver === approver,
      );
      if (index >= 0) satisfactions.splice(index, 1);
    },
    async dismissSatisfactions(scope, pullNumber, capacities) {
      const before = satisfactions.length;
      for (let index = satisfactions.length - 1; index >= 0; index -= 1) {
        const row = satisfactions[index];
        if (!row) continue;
        if (
          row.scope === scope &&
          row.pullNumber === pullNumber &&
          capacities.includes(row.capacity)
        ) {
          satisfactions.splice(index, 1);
        }
      }
      return before - satisfactions.length;
    },
    async carrySatisfactions(scope, pullNumber, headSha) {
      let moved = 0;
      for (const row of satisfactions) {
        if (row.scope === scope && row.pullNumber === pullNumber && row.headSha !== headSha) {
          row.headSha = headSha;
          moved += 1;
        }
      }
      return moved;
    },
  };
}

export function fakeEnroute(): EnrouteClient {
  const repository: EnrouteRepository = {
    key: "acme/widgets",
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  };

  const refuse = async (): Promise<never> => {
    throw new EnrouteError(5, "no such thing");
  };

  return {
    createRepository: refuse,
    async getRepository(key) {
      if (key !== repository.key) throw new EnrouteError(5, "no such repository");
      return repository;
    },
    async listRepositories() {
      return { repositories: [repository], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [repository];
    },
    deleteRepository: refuse,
    async listRefs() {
      return {
        // A proposal branch is an ordinary branch (0050), so it is in this list.
        refs: [
          { name: "refs/heads/main", objectId: BASE },
          { name: "refs/heads/pr/dana/fix-widgets", objectId: HEAD },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    updateRefs: refuse,
    async isAncestor() {
      return true;
    },
    getObject: refuse,
    listTree: refuse,
    listCommits: refuse,
    async diffCommit() {
      return {
        changes: [{ path: "src/index.ts" }, { path: "docs/guide.md" }],
        truncated: false,
      };
    },
    async findMergeBases() {
      return { baseCommitIds: [BASE], exhausted: false };
    },
    createCommit: refuse,
    close() {},
  };
}

export function metadata(): RepositoryMeta {
  return {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "Widgets",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-octocat", login: "octocat" },
    version: 1,
  };
}
