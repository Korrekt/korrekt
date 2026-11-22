import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { graphql } from "graphql";
import { Hono } from "hono";

import { nodeId, type ApiDeps, type ApiEnv } from "../src/api/v3/helpers";
import { createGraphQLSchema } from "../src/api/graphql/schema";
import { registerProposalRoutes } from "../src/api/v3/proposals";
import { registerPullRoutes } from "../src/api/v3/pulls";
import type { EnrouteClient } from "../src/enroute/api/client";
import { decideAuthorize, type AuthorizeDeps } from "../src/enroute/hooks/authorize";
import type { AuthorizeCall } from "../src/enroute/hooks/codec";
import { dispatchHook, type DispatchDeps } from "../src/enroute/hooks/dispatch";
import { mintToken, verifyToken } from "../src/enroute/hooks/token";
import { Reader } from "../src/enroute/hooks/wire";
import { accessFromClaims } from "../src/policy/access";
import {
  PROPOSAL_IDLE_SECONDS,
  PROPOSAL_QUOTA,
  createProposalPolicy,
} from "../src/policy/proposals";
import { createJsonlStore } from "../src/store/store";
import type { ProtectionRecord, PullRecord, RepositoryMeta } from "../src/store/types";

const SECRET = "test-secret";
const NOW = 1_700_000_000;
const MAIN = "c".repeat(40);
const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);
const TEXT = new TextDecoder();

/** The routes answer JSON objects; the assertions care about a few fields of them. */
async function bodyOf<T = Record<string, any>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type RefUpdate = { refname: string; oldObjectId?: string; newObjectId?: string };

/** Just enough of Enroute: the refs proposals move, and the commit a draft is titled after. */
function fakeEnroute() {
  const refs = new Map<string, string>([["refs/heads/main", MAIN]]);
  const updates: RefUpdate[] = [];

  const client = {
    async getRepository(key: string) {
      if (key !== "acme/widgets") throw new Error(`no such repository: ${key}`);
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs(_key: string, prefixes: string[] = []) {
      return {
        refs: [...refs.entries()]
          .filter(
            ([name]) => prefixes.length === 0 || prefixes.some((prefix) => name.startsWith(prefix)),
          )
          .map(([name, objectId]) => ({ name, objectId, updatedAt: NOW })),
        defaultBranch: "refs/heads/main",
      };
    },
    async updateRefs(_key: string, list: RefUpdate[]) {
      for (const update of list) {
        updates.push(update);
        if (update.newObjectId === undefined) refs.delete(update.refname);
        else refs.set(update.refname, update.newObjectId);
      }
      return list.map((update) => ({ refname: update.refname }));
    },
    async listCommits() {
      return {
        commits: [
          {
            id: FIRST,
            parentIds: [],
            treeId: "",
            author: { name: "Dana", email: "dana@example.com" },
            committer: { name: "Dana", email: "dana@example.com" },
            summary: "Fix the widget",
            body: "The widget was broken.",
          },
        ],
        nextPageToken: "",
      };
    },
  };

  return { client: client as unknown as EnrouteClient, refs, updates };
}

const meta: RepositoryMeta = {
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

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-proposals-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(meta, 0);
  const enroute = fakeEnroute();

  const authorize: AuthorizeDeps = {
    tokenSecret: SECRET,
    repoExists: (key) => key === "acme/widgets",
    isPublic: () => true,
    accessFor: (claims) => accessFromClaims(store, claims),
    acceptsContributions: async (key) =>
      (await store.repositories.get(key))?.acceptOutsideContributions !== false,
  };

  const policy = {
    protections: () => [],
    defaultBranch: async () => "main",
    publicUrl: "http://github.localhost",
    proposals: createProposalPolicy({
      store,
      enroute: enroute.client,
      publicUrl: "http://github.localhost",
    }),
  };

  const hooks = (now = NOW): DispatchDeps => ({ authorize, now, policy });

  const token = (login: string, groups: string[]) =>
    mintToken({ sub: `user-${login}`, login, groups, exp: NOW + 3600 }, SECRET);

  async function authorizeWrite(login: string, groups: string[]): Promise<Grant> {
    const call: AuthorizeCall = {
      kind: "authorize",
      repoPath: "acme/widgets.git",
      access: "ACCESS_WRITE",
      headers: [
        {
          name: "authorization",
          value: `Basic ${new TextEncoder().encode(`anyone:${token(login, groups)}`).toBase64()}`,
        },
      ],
    };
    return grantOf(await decideAuthorize(call, authorize, NOW));
  }

  return { store, enroute, hooks, policy, authorize, token, authorizeWrite };
}

interface Grant {
  kind: "granted" | "denied" | "empty";
  repoKey: string;
  actor: string;
  context: Uint8Array;
  denial: number;
}

interface Fields {
  bytes: Map<number, Uint8Array[]>;
  varints: Map<number, number[]>;
}

/** A field-number view of one message, which is all these assertions need. */
function fieldsOf(bytes: Uint8Array): Fields {
  const reader = new Reader(bytes);
  const fields: Fields = { bytes: new Map(), varints: new Map() };

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (wire === 2) {
      fields.bytes.set(field, [...(fields.bytes.get(field) ?? []), reader.bytes()]);
    } else if (wire === 0) {
      fields.varints.set(field, [...(fields.varints.get(field) ?? []), reader.varint()]);
    } else {
      throw new Error(`unexpected wire type ${wire}`);
    }
  }

  return fields;
}

const first = (fields: Fields, number: number): Uint8Array | undefined =>
  fields.bytes.get(number)?.[0];

const text = (fields: Fields, number: number): string =>
  TEXT.decode(first(fields, number) ?? new Uint8Array(0));

function grantOf(bytes: Uint8Array): Grant {
  const answer = first(fieldsOf(bytes), 1);
  if (!answer) {
    return { kind: "empty", repoKey: "", actor: "", context: new Uint8Array(0), denial: 0 };
  }

  const response = fieldsOf(answer);
  const granted = first(response, 1);
  if (granted) {
    const fields = fieldsOf(granted);
    const repo = first(fields, 1);
    return {
      kind: "granted",
      repoKey: repo ? text(fieldsOf(repo), 1) : "",
      actor: text(fields, 2),
      context: first(fields, 3) ?? new Uint8Array(0),
      denial: 0,
    };
  }

  const denied = first(response, 2);
  return {
    kind: denied ? "denied" : "empty",
    repoKey: "",
    actor: "",
    context: new Uint8Array(0),
    denial: denied ? (fieldsOf(denied).varints.get(1)?.[0] ?? 0) : 0,
  };
}

/** The `post_receive` lines, which are where a proposal announces its pull request. */
function postMessages(bytes: Uint8Array): string[] {
  const answer = first(fieldsOf(bytes), 3);
  if (!answer) return [];
  return (fieldsOf(answer).bytes.get(1) ?? []).map((line) => TEXT.decode(line));
}

function judgementsOf(bytes: Uint8Array, refname: string): string {
  const answer = first(fieldsOf(bytes), 2);
  if (!answer) return "none";
  for (const judgement of fieldsOf(answer).bytes.get(1) ?? []) {
    const fields = fieldsOf(judgement);
    if (text(fields, 1) !== refname) continue;
    return (fields.varints.get(2)?.[0] ?? 0) === 1 ? "ALLOW" : "REFUSE";
  }
  return "none";
}

function preReceive(
  deps: DispatchDeps,
  context: Uint8Array,
  commands: Array<{ refname: string; oldObjectId?: string; newObjectId?: string }>,
) {
  return dispatchHook(
    {
      kind: "pre_receive",
      repoKey: "acme/widgets",
      actor: "user-dana",
      commands: commands.map((command) => ({ ...command, force: false })),
      pushOptions: [],
      context,
    },
    deps,
  );
}

function postReceive(
  deps: DispatchDeps,
  context: Uint8Array,
  commands: Array<{ refname: string; oldObjectId?: string; newObjectId?: string }>,
) {
  return dispatchHook(
    {
      kind: "post_receive",
      repoKey: "acme/widgets",
      actor: "user-dana",
      commands: commands.map((command) => ({ ...command, force: false })),
      pushOptions: [],
      context,
    },
    deps,
  );
}

function pull(number: number, branch: string, state: PullRecord["state"] = "open"): PullRecord {
  const owner = branch.split("/")[1] ?? "dana";
  return {
    id: String(number),
    version: 1,
    number,
    title: branch,
    body: "",
    state,
    draft: true,
    author: { sub: `user-${owner}`, login: owner },
    headRef: branch,
    headSha: FIRST,
    baseRef: "main",
    baseSha: MAIN,
    createdAt: NOW,
    updatedAt: NOW,
    lastPushAt: NOW,
  };
}

describe("proposal push authorization", () => {
  test("a reader may push its own proposal branch when contributions are on", async () => {
    const { authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    expect(grant.kind).toBe("granted");
    expect(grant.context.length).toBeGreaterThan(0);

    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("a reader is refused when the repository does not accept contributions", async () => {
    const { store, authorizeWrite } = await fixture();
    await store.repositories.put({ ...meta, acceptOutsideContributions: false, version: 2 }, 1);

    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    expect(grant.kind).toBe("denied");
    expect(grant.denial).toBe(2);
  });

  test("another account's proposal branch is refused", async () => {
    const { authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/erin/fix", newObjectId: FIRST },
    ]);

    expect(judgementsOf(answer, "refs/heads/pr/erin/fix")).toBe("REFUSE");
  });

  test("a broad protection rule refuses main but never a proposal branch", async () => {
    const { policy, authorizeWrite, hooks } = await fixture();
    const broad: ProtectionRecord = {
      id: "refs/heads/*",
      pattern: "refs/heads/*",
      allowDirectPush: false,
      blockForce: true,
      blockDelete: true,
      requiredApprovals: 0,
      dismissStale: true,
      requireUpToDate: true,
      version: 1,
    };
    const protectedDeps: DispatchDeps = {
      ...hooks(),
      policy: { ...policy, protections: () => [broad] },
    };
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    const answer = await preReceive(protectedDeps, grant.context, [
      { refname: "refs/heads/main", oldObjectId: MAIN, newObjectId: SECOND },
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    // 0050: the rule is written for the branches a maintainer pushes to, and a proposal
    // branch is not one of them.
    expect(judgementsOf(answer, "refs/heads/main")).toBe("REFUSE");
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("a maintainer may push any proposal branch", async () => {
    const { authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("octocat", ["korrekt:acme:write"]);

    expect(grant.kind).toBe("granted");
    // A writer's grant carries no proposal context: its namespace is not narrowed.
    expect(grant.context.length).toBe(0);

    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST, newObjectId: SECOND },
    ]);
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("no context means no proposal branch", async () => {
    const { hooks } = await fixture();
    const answer = await preReceive(hooks(), new Uint8Array(0), [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);
    // Judged as an ordinary writer: the ref is not protected, so nothing refuses it.
    expect(judgementsOf(answer, "refs/heads/pr/dana/fix")).toBe("ALLOW");
  });

  test("a branch over the quota is refused", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const repo = store.repo("acme/widgets");
    for (let number = 1; number <= PROPOSAL_QUOTA; number++) {
      await repo.pulls.put(pull(number, `pr/dana/branch-${number}`), 0);
    }

    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/one-too-many", newObjectId: FIRST },
    ]);

    expect(judgementsOf(answer, "refs/heads/pr/dana/one-too-many")).toBe("REFUSE");
  });

  test("a push that creates two branches is counted twice", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const repo = store.repo("acme/widgets");
    for (let number = 1; number < PROPOSAL_QUOTA; number++) {
      await repo.pulls.put(pull(number, `pr/dana/branch-${number}`), 0);
    }

    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    const answer = await preReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/first", newObjectId: FIRST },
      { refname: "refs/heads/pr/dana/second", newObjectId: SECOND },
    ]);

    expect(judgementsOf(answer, "refs/heads/pr/dana/first")).toBe("ALLOW");
    expect(judgementsOf(answer, "refs/heads/pr/dana/second")).toBe("REFUSE");
  });
});

describe("proposal lifecycle on post_receive", () => {
  test("the first push opens a draft pull request and a later push keeps it a draft", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);

    const created = await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);
    expect(postMessages(created).join("\n")).toContain("(draft)");

    let pulls = await store.repo("acme/widgets").pulls.list();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      number: 1,
      state: "open",
      draft: true,
      title: "Fix the widget",
      headRef: "pr/dana/fix",
      headSha: FIRST,
      baseRef: "main",
      baseSha: MAIN,
    });
    expect(pulls[0]?.author.login).toBe("dana");

    const later = NOW + 600;
    await postReceive(hooks(later), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST, newObjectId: SECOND },
    ]);

    pulls = await store.repo("acme/widgets").pulls.list();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]?.draft).toBe(true);
    expect(pulls[0]?.headSha).toBe(SECOND);
    expect(pulls[0]?.lastPushAt).toBe(later);
  });

  test("a promoted proposal stays promoted across a push", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    const repo = store.repo("acme/widgets");
    const created = (await repo.pulls.list())[0] as PullRecord;
    await repo.pulls.put(
      { ...created, draft: false, version: created.version + 1 },
      created.version,
    );

    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST, newObjectId: SECOND },
    ]);

    expect((await repo.pulls.list())[0]?.draft).toBe(false);
  });

  test("deleting the branch closes the pull request", async () => {
    const { store, authorizeWrite, hooks } = await fixture();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", oldObjectId: FIRST },
    ]);

    const pulls = await store.repo("acme/widgets").pulls.list();
    expect(pulls[0]?.state).toBe("closed");
    expect(pulls[0]?.closedAt).toBe(NOW);
  });

  test("an idle branch with no open pull request is deleted", async () => {
    const { store, enroute, hooks } = await fixture();
    const repo = store.repo("acme/widgets");
    const stale: PullRecord = {
      ...pull(1, "pr/dana/stale", "closed"),
      closedAt: NOW - PROPOSAL_IDLE_SECONDS - 60,
      lastPushAt: NOW - PROPOSAL_IDLE_SECONDS - 60,
    };
    await repo.pulls.put(stale, 0);
    enroute.refs.set("refs/heads/pr/dana/stale", FIRST);

    // Any push to a repository holding proposals runs the sweep.
    await postReceive(hooks(), new Uint8Array(0), [
      { refname: "refs/heads/main", oldObjectId: MAIN, newObjectId: SECOND },
    ]);

    expect(enroute.refs.has("refs/heads/pr/dana/stale")).toBe(false);
    expect(enroute.updates).toContainEqual({
      refname: "refs/heads/pr/dana/stale",
      oldObjectId: FIRST,
    });
  });

  test("a live proposal is not expired", async () => {
    const { store, enroute, hooks } = await fixture();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/live"), 0);
    enroute.refs.set("refs/heads/pr/dana/live", FIRST);
    enroute.refs.set("refs/heads/pr/dana/open", FIRST);
    await store.repo("acme/widgets").pulls.put(pull(2, "pr/dana/open"), 0);

    await postReceive(hooks(), new Uint8Array(0), [
      { refname: "refs/heads/main", oldObjectId: MAIN, newObjectId: SECOND },
    ]);

    expect(enroute.refs.has("refs/heads/pr/dana/live")).toBe(true);
  });
});

describe("proposals over REST", () => {
  async function service() {
    const base = await fixture();
    const deps: ApiDeps = {
      enroute: base.enroute.client,
      store: base.store,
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
      tokenSecret: SECRET,
      now: () => NOW,
    };

    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      const header = c.req.header("authorization") ?? "";
      const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
      const verified = await verifyToken(token, SECRET, NOW);
      if (!verified.ok) return c.json({ message: "Requires authentication" }, 401);
      c.set("claims", verified.claims);
      c.set("access", await accessFromClaims(base.store, verified.claims));
      await next();
    });
    registerPullRoutes(api, deps);
    registerProposalRoutes(api, deps);

    const request = (login: string, groups: string[], path: string, init: RequestInit = {}) =>
      api.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${base.token(login, groups)}`,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    return { ...base, deps, request };
  }

  test("closing a proposal deletes its branch", async () => {
    const { store, enroute, authorizeWrite, hooks, request } = await service();
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    await postReceive(hooks(), grant.context, [
      { refname: "refs/heads/pr/dana/fix", newObjectId: FIRST },
    ]);

    const response = await request(
      "octocat",
      ["korrekt:acme:write"],
      "/repos/acme/widgets/pulls/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: "closed" }),
      },
    );

    expect(response.status).toBe(200);
    expect((await bodyOf(response)).state).toBe("closed");
    expect(enroute.updates).toContainEqual({
      refname: "refs/heads/pr/dana/fix",
      oldObjectId: FIRST,
    });
    expect(await store.repo("acme/widgets").pulls.list()).toHaveLength(1);
  });

  test("`gh pr close` deletes the branch through GraphQL", async () => {
    const { store, enroute, deps } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const result = await graphql({
      schema: createGraphQLSchema(),
      source: `mutation ($id: ID!) {
        closePullRequest(input: { pullRequestId: $id }) {
          pullRequest { number state }
        }
      }`,
      variableValues: { id: nodeId("PullRequest", "acme/widgets#1") },
      contextValue: {
        deps,
        claims: {
          sub: "user-octocat",
          login: "octocat",
          groups: ["korrekt:acme:write"],
          exp: NOW + 3600,
        },
      },
    });

    expect(result.errors).toBeUndefined();
    expect(await store.repo("acme/widgets").pulls.get("1")).toMatchObject({ state: "closed" });
    expect(enroute.updates).toContainEqual({
      refname: "refs/heads/pr/dana/fix",
      oldObjectId: FIRST,
    });
  });

  test("a closed proposal cannot be reopened", async () => {
    const { store, request } = await service();
    await store
      .repo("acme/widgets")
      .pulls.put({ ...pull(1, "pr/dana/fix", "closed"), closedAt: NOW }, 0);

    const response = await request(
      "octocat",
      ["korrekt:acme:write"],
      "/repos/acme/widgets/pulls/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state: "open" }),
      },
    );

    expect(response.status).toBe(422);
  });

  test("the switch is readable, writable and audited", async () => {
    const { store, authorizeWrite, request } = await service();

    const before = await request(
      "dana",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/settings",
    );
    expect(before.status).toBe(200);
    expect((await bodyOf(before)).accept_outside_contributions).toBe(true);

    const refused = await request(
      "dana",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/settings",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept_outside_contributions: false }),
      },
    );
    expect(refused.status).toBe(403);

    const updated = await request(
      "octocat",
      ["korrekt:acme:write"],
      "/repos/acme/widgets/proposals/settings",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accept_outside_contributions: false }),
      },
    );
    expect(updated.status).toBe(200);
    expect(await bodyOf(updated)).toEqual({ accept_outside_contributions: false });
    expect((await store.repositories.get("acme/widgets"))?.acceptOutsideContributions).toBe(false);

    const audit = await store.audit.list();
    expect(audit.some((entry) => entry.action === "repo.update")).toBe(true);

    // The switch reaches the push path, not just the route.
    const grant = await authorizeWrite("dana", ["korrekt:acme:read"]);
    expect(grant.kind).toBe("denied");
  });

  test("the list carries the owner and the caller's quota", async () => {
    const { store, request } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const response = await request("dana", ["korrekt:acme:read"], "/repos/acme/widgets/proposals");
    expect(response.status).toBe(200);

    const body = await bodyOf(response);
    expect(body.accept_outside_contributions).toBe(true);
    expect(body.quota).toEqual({ limit: PROPOSAL_QUOTA, used: 1, remaining: PROPOSAL_QUOTA - 1 });
    expect(body.proposals).toHaveLength(1);
    expect(body.proposals[0]).toMatchObject({
      number: 1,
      owner: "dana",
      branch: "pr/dana/fix",
      draft: true,
      state: "open",
    });
  });

  test("the author promotes a draft without write access", async () => {
    const { store, request } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const promoted = await request(
      "dana",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draft: false }),
      },
    );
    expect(promoted.status).toBe(200);
    expect((await bodyOf(promoted)).draft).toBe(false);
    expect((await store.repo("acme/widgets").pulls.list())[0]?.draft).toBe(false);
  });

  test("somebody else cannot promote another account's draft", async () => {
    const { store, request } = await service();
    await store.repo("acme/widgets").pulls.put(pull(1, "pr/dana/fix"), 0);

    const refused = await request(
      "erin",
      ["korrekt:acme:read"],
      "/repos/acme/widgets/proposals/1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draft: false }),
      },
    );
    expect(refused.status).toBe(403);
  });
});
