import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { EnrouteError } from "../src/enroute/grpc/status";
import { createJsonlStore } from "../src/store/store";
import type {
  ApprovalRule,
  ApprovalRuleApprover,
  ApprovalRuleDraft,
  ApprovalRuleStore,
  ApprovalSatisfaction,
} from "../src/policy/approval-rules";
import type { PullRecord, RepositoryMeta, TeamRecord, UserRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function user(login: string): UserRecord {
  return { id: login, login, version: 1, updatedAt: NOW };
}

function team(id: string, name: string, members: string[]): TeamRecord {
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
function memoryApprovalStore(): ApprovalRuleStore {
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

function fakeEnroute(): EnrouteClient {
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

function metadata(): RepositoryMeta {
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

async function fixture(options: { queued?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-approvals-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  await store.repositories.put(metadata(), 0);
  for (const login of ["octocat", "dana", "alice", "bob"]) {
    await store.users.put(user(login), 0);
  }
  await store.teams.put(team("acme/frontend", "Frontend", ["alice", "dana"]), 0);
  await store.teams.put(team("acme/backend", "Backend", ["bob", "dana"]), 0);

  const pull: PullRecord = {
    id: "1",
    version: 1,
    number: 1,
    title: "Fix the widgets",
    body: "",
    state: "open",
    draft: true,
    author: { sub: "user-dana", login: "dana" },
    headRef: "pr/dana/fix-widgets",
    headSha: HEAD,
    baseRef: "main",
    baseSha: BASE,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await store.repo("acme/widgets").pulls.put(pull, 0);

  const approvalRules = memoryApprovalStore();
  const enroute = fakeEnroute();
  const deps: ApiDeps & { approvalRules: ApprovalRuleStore } = {
    enroute,
    store,
    approvalRules,
    mergeQueue: {
      list: async () =>
        options.queued
          ? [
              {
                id: "1",
                version: 1,
                pullNumber: 1,
                headSha: HEAD,
                baseRef: "main",
                enqueuedBy: { sub: "user-octocat", login: "octocat" },
                enqueuedAt: NOW,
                state: "queued" as const,
                updatedAt: NOW,
              },
            ]
          : [],
      enqueue: async () => {
        throw new Error("not used");
      },
      remove: async () => {},
      kick: () => {},
      start: async () => {},
      stop: () => {},
    },
    registry: {
      ready: () => true,
      has: (key) => key === "acme/widgets",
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
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: true,
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  async function signedIn(login: string, groups: string[]): Promise<string> {
    const token = await session.issue({ sub: `user-${login}`, login, groups }, NOW);
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  }

  async function write(floor: number, rules: ApprovalRuleDraft[]): Promise<void> {
    await approvalRules.replaceRules("acme/widgets", { floor, rules });
  }

  async function approve(ruleId: string | undefined, approver: string, capacity: string) {
    await approvalRules.putSatisfaction({
      scope: "acme/widgets",
      pullNumber: 1,
      ...(ruleId ? { ruleId } : {}),
      approver,
      capacity,
      headSha: HEAD,
      satisfiedAt: NOW,
    });
  }

  return { app, store, approvalRules, signedIn, write, approve, pull };
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}

describe("the approvals UI", () => {
  test("a pull row's draft marker survives the narrow layout, its byline does not", async () => {
    const { app, signedIn } = await fixture();
    const cookie = await signedIn("alice", ["korrekt:acme:read"]);
    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain('class="muted console-bar__repo"');
    expect(page).toContain('class="console-foot__extra"');

    const row = page.slice(
      page.indexOf('class="crow"'),
      page.indexOf("</a>", page.indexOf('class="crow"')),
    );
    // `Draft` is the row's own state, so it lives outside the byline that a phone width
    // hides; the author and age live inside it.
    expect(row).toContain('class="pill pill--draft"');
    expect(row).toContain('class="crow-byline"');
    const byline = row.slice(row.indexOf('class="crow-byline"'));
    expect(byline).toContain("dana");
    expect(byline).not.toContain("Draft");
  });

  test("the merge box lists every requirement with its audience and counted approvals", async () => {
    const { app, signedIn, write, approve } = await fixture();
    await write(2, [
      {
        id: "src",
        pattern: "src/**",
        mode: "path",
        count: 1,
        approvers: [{ kind: "team", subject: "acme/frontend" }],
      },
      {
        id: "docs",
        pattern: "docs/**",
        mode: "path",
        count: 1,
        optional: true,
        approvers: [{ kind: "user", subject: "bob" }],
      },
    ]);
    await approve("src", "alice", "rule:src");

    const cookie = await signedIn("alice", ["korrekt:acme:read"]);
    // The pull has one rendering: the console's record pane carries the merge box.
    const response = await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie } });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The floor is unsatisfied: one distinct approver, two required.
    expect(page).toContain("2 approving reviews");
    expect(page).toContain("1 of 2 approvals");
    // Every requirement names who may satisfy it.
    expect(page).toContain("can approve: the Frontend team");
    expect(page).toContain("can approve: @bob");
    // And which approvals already count.
    expect(page).toContain("1 of 1 approval · @alice");
    // An optional rule is shown and does not block.
    expect(page).toContain("Optional");
    expect(page).toContain("does not block");
    // Blocking and optional requirements that are not met both say so in a word.
    expect(page).toContain("Unmet");

    const requirements = (page.match(/class="requirement( met)?"/g) ?? []).length;
    expect(requirements).toBe(3);
  });

  test("the record pane carries the merge, queue, reviewer and proposal controls", async () => {
    const { app, signedIn } = await fixture();
    const dana = await signedIn("dana", ["korrekt:acme:read"]);

    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: dana } })
    ).text();

    // Merge is separate from review: the pane keeps its three review endings, and the
    // merge gate below them is a few facts rows and one button.
    expect(page).toContain('value="APPROVE"');
    expect(page).toContain('value="REQUEST_CHANGES"');
    expect(page).toContain('action="/acme/widgets/pull/1/merge"');
    expect(page).toContain('name="merge_method" value="squash"');
    expect(page).toContain("Squash and merge");
    expect(page).toContain('action="/acme/widgets/pull/1/enqueue"');
    expect(page).toContain("Add to merge queue");
    expect(page).toContain('action="/acme/widgets/pull/1/state"');
    expect(page).toContain("Close pull request");
    // Requesting a review opens from beside the reviewer list it changes.
    expect(page).toContain('action="/acme/widgets/pull/1/reviewers"');
    expect(page).toContain('name="reviewers"');
    // Marking draft or ready is the proposal's control, and it is the author's.
    expect(page).toContain('action="/repos/acme/widgets/proposals/1"');
    expect(page).toContain("Mark ready for review");
    // Every one of them returns to this pane rather than to the record's retired page.
    expect(page).toContain('name="next" value="/acme/widgets/pulls?selected=1"');
  });

  test("a queued pull offers the way out of the queue, and it comes back to the pane", async () => {
    const { app, signedIn } = await fixture({ queued: true });
    const cookie = await signedIn("octocat", ["korrekt:acme:write"]);

    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain('action="/acme/widgets/pull/1/dequeue"');
    expect(page).toContain("Remove from queue");
    expect(page).toContain('name="next" value="/acme/widgets/pulls?selected=1"');
    // While it is queued there is nothing to enqueue, so that form is not offered.
    expect(page).not.toContain('action="/acme/widgets/pull/1/enqueue"');

    const removed = await app.request("/acme/widgets/pull/1/dequeue", {
      ...form({ next: "/acme/widgets/pulls?selected=1" }),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(removed.status).toBe(303);
    expect(removed.headers.get("location")).toBe("/acme/widgets/pulls?selected=1");
  });

  test("the capacity selector appears only when the viewer may approve as more than one", async () => {
    const { app, signedIn, write } = await fixture();
    await write(0, [
      {
        id: "frontend",
        pattern: "src/**",
        mode: "path",
        count: 1,
        label: "Frontend",
        approvers: [{ kind: "team", subject: "acme/frontend" }],
      },
      {
        id: "lead",
        pattern: "src/**",
        mode: "path",
        count: 1,
        // Two rules may derive the same label (0031); the select still has to tell them
        // apart, which is why the option carries the path when the labels collide.
        label: "Frontend",
        approvers: [{ kind: "user", subject: "alice" }],
      },
      {
        id: "backend",
        pattern: "src/**",
        mode: "path",
        count: 1,
        label: "Backend",
        approvers: [{ kind: "user", subject: "bob" }],
      },
    ]);

    const alice = await signedIn("alice", ["korrekt:acme:read"]);
    const multi = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: alice } })
    ).text();
    expect(multi).toContain('name="capacity"');
    expect(multi).toContain("<select");
    expect(multi).toContain('<option value="rule:frontend">Frontend (src/**)</option>');
    expect(multi).toContain('<option value="rule:lead">Frontend (src/**)</option>');
    // Not eligible for the backend rule, so it is not offered.
    expect(multi).not.toContain('<option value="rule:backend">');

    const bob = await signedIn("bob", ["korrekt:acme:read"]);
    const single = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: bob } })
    ).text();
    // Eligible for exactly one rule: no choice to present, so the value is implied.
    expect(single).not.toContain('<select class="select" name="capacity">');
    expect(single).toContain('name="capacity" value="rule:backend"');
  });

  test("the rules editor refuses an invalid rule in the API's words and keeps the input", async () => {
    const { app, signedIn, approvalRules } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:write"]);

    const response = await app.request("/repos/acme/widgets/approval-rules", {
      ...form({
        intent: "add",
        floor: "0",
        carried: "[]",
        pattern: "src/**",
        mode: "path",
        count: "0",
        label: "",
        approvers: "@dana",
      }),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });

    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain("A rule needs at least one approval, at most 10.");
    // The typed rule comes back with the refusal, instead of an empty form.
    expect(page).toContain('value="src/**"');
    // Nothing was written.
    expect(await approvalRules.loadRules("acme/widgets")).toEqual([]);
  });

  test("a valid rule is saved and comes back on the page", async () => {
    const { app, signedIn, approvalRules } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:admin"]);

    const saved = await app.request("/repos/acme/widgets/approval-rules", {
      ...form({
        intent: "add",
        floor: "1",
        carried: "[]",
        pattern: "src/**",
        mode: "path",
        count: "2",
        label: "Frontend",
        approvers: "@alice, acme/frontend",
      }),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/acme/widgets/settings/approvals?status=saved");

    const rules = await approvalRules.loadRules("acme/widgets");
    expect(rules.find((rule) => rule.mode === "floor")?.count).toBe(1);
    const rule = rules.find((candidate) => candidate.mode === "path");
    expect(rule?.label).toBe("Frontend");
    expect(rule?.approvers).toEqual([
      { kind: "user", subject: "alice" },
      { kind: "team", subject: "acme/frontend" },
    ] as ApprovalRuleApprover[]);

    const page = await (
      await app.request("/acme/widgets/settings/approvals?status=saved", {
        headers: { cookie },
      })
    ).text();
    expect(page).toContain("Approval rules saved.");
    expect(page).toContain("Frontend");
  });
});

describe("the proposals UI", () => {
  test("the branch list separates proposal branches from the rest", async () => {
    const { app, signedIn } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:write"]);

    const page = await (
      await app.request("/acme/widgets/branches", { headers: { cookie } })
    ).text();

    expect(page).toContain("Proposal branches");
    expect(page).toContain("pr/dana/fix-widgets");
    expect(page).toContain("owned by @dana");
    expect(page).toContain("Draft");
    expect(page).toContain("Pull request #1");
    expect(page).toContain("Other branches");
    expect(page).toContain("main");
  });

  test("the proposal owner and the draft control are on the pull request page", async () => {
    const { app, store, signedIn } = await fixture();
    const dana = await signedIn("dana", ["korrekt:acme:read"]);

    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: dana } })
    ).text();
    expect(page).toContain("owns <code>pr/dana/fix-widgets</code>");
    expect(page).toContain("Mark ready for review");

    const promoted = await app.request("/repos/acme/widgets/proposals/1", {
      ...form({ draft: "0" }),
      headers: { cookie: dana, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(promoted.status).toBe(303);
    expect((await store.repo("acme/widgets").pulls.get("1"))?.draft).toBe(false);

    const after = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: dana } })
    ).text();
    expect(after).toContain("Convert to draft");
  });

  test("a reader who is neither author nor maintainer gets no draft control", async () => {
    const { app, signedIn } = await fixture();
    const alice = await signedIn("alice", ["korrekt:acme:read"]);

    const response = await app.request("/acme/widgets/pulls?selected=1", {
      headers: { cookie: alice },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("owns <code>pr/dana/fix-widgets</code>");
    expect(page).not.toContain("Mark ready for review");
  });

  test("the outside-contributions switch is shown and written through the API", async () => {
    const { app, store, signedIn } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:admin"]);

    const before = await (
      await app.request("/acme/widgets/settings/proposals", { headers: { cookie } })
    ).text();
    expect(before).toContain("Accept proposals from readers without write access");
    expect(before).toContain("checked");

    const saved = await app.request("/repos/acme/widgets/proposals/settings", {
      ...form({}),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/acme/widgets/settings/proposals?status=saved");

    const meta = await store.repositories.get("acme/widgets");
    expect(meta?.acceptOutsideContributions).toBe(false);

    const after = await (
      await app.request("/acme/widgets/settings/proposals?status=saved", {
        headers: { cookie },
      })
    ).text();
    expect(after).toContain("does not delete existing proposal");
    expect(after).not.toContain("checked");
  });
});
