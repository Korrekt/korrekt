import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { createSessionService } from "../../src/auth/session";
import { createJsonlStore } from "../../src/store/store";
import type { ApprovalRuleDraft, ApprovalRuleStore } from "../../src/policy/approval-rules";
import type { PullRecord } from "../../src/store/types";
import {
  BASE,
  HEAD,
  NOW,
  dirs,
  fakeEnroute,
  memoryApprovalStore,
  metadata,
  team,
  user,
} from "./fixtures";

export async function fixture(options: { queued?: boolean } = {}) {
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

export function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}
