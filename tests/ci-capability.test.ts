import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import {
  CAPABILITY_MAX_LIFETIME_SECONDS,
  capabilityActor,
  mintCapability,
  parseCapabilityActor,
} from "../src/ci/capability";
import { parsePipeline } from "../src/ci/config";
import {
  createCiPolicyStore,
  judgeCiPush,
  parseCiPushPolicy,
  type CiPushPolicyStore,
} from "../src/ci/policy";
import { createRun } from "../src/ci/queue";
import { runnerScopeOf } from "../src/auth/runner";
import type { EnrouteClient } from "../src/enroute/api/client";
import { decideAuthorize } from "../src/enroute/hooks/authorize";
import {
  encodePreReceiveResponse,
  type AuthorizeCall,
  type RefCommand,
} from "../src/enroute/hooks/codec";
import { dispatchHook, type DispatchDeps, type PolicyDeps } from "../src/enroute/hooks/dispatch";
import { mintToken, verifyToken, type JobCapabilityClaim } from "../src/enroute/hooks/token";
import { Reader } from "../src/enroute/hooks/wire";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { createJsonlStore } from "../src/store/store";

const SECRET = "ci-capability-secret";
const NOW = 1_700_000_000;
const OWN_REPO = "acme/widgets";
const OTHER_REPO = "acme/gadgets";
const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const NEW = "c".repeat(40);

const FORBIDDEN = 2;

function claim(overrides: Partial<JobCapabilityClaim> = {}): JobCapabilityClaim {
  return {
    repo: OWN_REPO,
    sha: SHA,
    ref: "refs/heads/main",
    refProtected: true,
    pipeline: "run-1",
    pipelineNumber: 1,
    job: "job-1",
    jobName: "build",
    ...overrides,
  };
}

function capability(overrides: Partial<JobCapabilityClaim> = {}, now = NOW) {
  return mintCapability({
    ...claim(overrides),
    secret: SECRET,
    login: "octocat",
    now,
    lifetimeSeconds: 300,
  });
}

// ── the token's shape ─────────────────────────────────────────────────────

describe("a CI capability is a normal token with restricted claims (0046)", () => {
  test("verifies through the same path and names exactly one job", async () => {
    const minted = capability();
    const result = await verifyToken(minted.token, SECRET, NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.claims.capability).toEqual(claim());
    expect(result.claims.groups).toEqual([]);
    expect(result.claims.runner).toBeUndefined();
    expect(result.claims.login).toBe("octocat");
    expect(result.claims.jti).toBeDefined();
  });

  test("expires, and its lifetime is bounded even when asked for a month", async () => {
    const short = capability();
    expect(short.claims.exp).toBe(NOW + 300);
    expect((await verifyToken(short.token, SECRET, NOW + 301)).ok).toBe(false);

    const long = mintCapability({
      ...claim(),
      secret: SECRET,
      login: "octocat",
      now: NOW,
      lifetimeSeconds: 30 * 24 * 3600,
    });
    expect(long.claims.exp).toBe(NOW + CAPABILITY_MAX_LIFETIME_SECONDS);
    expect(
      (await verifyToken(long.token, SECRET, NOW + CAPABILITY_MAX_LIFETIME_SECONDS + 1)).ok,
    ).toBe(false);
  });

  test("a capability with a group claim is refused, not read as a person", async () => {
    const token = mintToken(
      {
        sub: capabilityActor(claim()),
        login: "octocat",
        // A capability that also carried a group would be a person's token with extra
        // steps, so `verifyToken` refuses the combination outright.
        groups: ["korrekt:acme:write"],
        capability: claim(),
        exp: NOW + 300,
        iat: NOW,
      },
      SECRET,
    );
    const result = await verifyToken(token, SECRET, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("malformed claims");
  });

  test("the actor carries the facts and nothing else parses as one", () => {
    const actor = capabilityActor(claim());
    expect(parseCapabilityActor(actor)).toEqual(claim());
    expect(parseCapabilityActor("octocat")).toBeUndefined();
    expect(parseCapabilityActor(undefined)).toBeUndefined();
    expect(parseCapabilityActor(`${actor}x`)).toBeUndefined();
  });

  test("runnerScopeOf reads it as a scoped worker, not a person", () => {
    const scope = runnerScopeOf({ capability: claim() });
    expect(scope).toEqual({ kind: "runner", repo: OWN_REPO, capability: claim() });
    expect(runnerScopeOf({})).toEqual({ kind: "person" });
  });
});

// ── the Git path ──────────────────────────────────────────────────────────

const bearer = (token: string) => [{ name: "authorization", value: `Bearer ${token}` }];
const authorizeCall = (overrides: Partial<AuthorizeCall> = {}): AuthorizeCall => ({
  kind: "authorize",
  repoPath: `${OWN_REPO}.git`,
  access: "ACCESS_READ",
  headers: [],
  ...overrides,
});

type Answer =
  | { kind: "granted"; repoKey: string; actor: string }
  | { kind: "denied"; denial: number }
  | { kind: "unknown" };

function parseMessage(bytes: Uint8Array): Map<number, Uint8Array[]> {
  const reader = new Reader(bytes);
  const fields = new Map<number, Uint8Array[]>();
  while (!reader.done) {
    const { field, wire } = reader.tag();
    const value = wire === 2 ? reader.bytes() : reader.varint();
    const entry = typeof value === "number" ? new Uint8Array([value]) : value;
    fields.set(field, [...(fields.get(field) ?? []), entry]);
  }
  return fields;
}

function answer(bytes: Uint8Array): Answer {
  const first = (fields: Map<number, Uint8Array[]>, field: number) => fields.get(field)?.[0];
  const authorize = first(parseMessage(bytes), 1);
  if (!authorize) return { kind: "unknown" };
  const response = parseMessage(authorize);

  const granted = first(response, 1);
  if (granted) {
    const fields = parseMessage(granted);
    const repo = parseMessage(first(fields, 1) ?? new Uint8Array());
    return {
      kind: "granted",
      repoKey: new TextDecoder().decode(first(repo, 1)),
      actor: new TextDecoder().decode(first(fields, 2)),
    };
  }
  const denied = first(response, 2);
  if (denied) return { kind: "denied", denial: parseMessage(denied).get(1)?.[0]?.[0] ?? 0 };
  return { kind: "unknown" };
}

describe("a capability on the Git path (0046)", () => {
  const deps = { tokenSecret: SECRET, repoExists: () => true };

  test("clones the repository its job builds", async () => {
    const token = capability().token;
    expect(
      answer(await decideAuthorize(authorizeCall({ headers: bearer(token) }), deps, NOW)),
    ).toEqual({ kind: "granted", repoKey: OWN_REPO, actor: capabilityActor(claim()) });
  });

  test("may push its own repository — the refs are what pre_receive decides", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({ access: "ACCESS_WRITE", headers: bearer(token) }),
        deps,
        NOW,
      ),
    );
    // Authorize cannot see a refname; granting write here and judging the ref in the hook
    // is what makes a policy-gated CI push possible at all (0046).
    expect(result.kind).toBe("granted");
  });

  test("is refused on any other repository", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({
          repoPath: `${OTHER_REPO}.git`,
          access: "ACCESS_WRITE",
          headers: bearer(token),
        }),
        deps,
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("an unspecified access is refused rather than guessed at", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({ access: "ACCESS_UNSPECIFIED", headers: bearer(token) }),
        deps,
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("a group roster cannot widen it", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({ repoPath: `${OTHER_REPO}.git`, headers: bearer(token) }),
        {
          tokenSecret: SECRET,
          repoExists: () => true,
          accessFor: () => ({ writes: new Set(["acme"]), reads: new Set(["acme"]), admin: true }),
        },
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });
});

// ── the REST path ─────────────────────────────────────────────────────────

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function personToken(): string {
  return mintToken(
    { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"], exp: NOW + 3600, iat: NOW },
    SECRET,
  );
}

async function restHarness(): Promise<{
  api: ReturnType<typeof createApiV3>;
  jobs: Array<{ id: string; name: string }>;
  foreignJobs: Array<{ id: string; name: string }>;
}> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-capability-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  const parsed = parsePipeline(
    [
      "jobs:",
      "  build:",
      "    image: alpine:3.20",
      "    steps:",
      "      - run: echo build",
      "  test:",
      "    image: alpine:3.20",
      "    steps:",
      "      - run: echo test",
    ].join("\n"),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));

  await createRun(store.repo(OWN_REPO), {
    repo: OWN_REPO,
    sha: SHA,
    ref: "refs/heads/main",
    event: "push",
    pipeline: parsed.pipeline,
    createdBy: "octocat",
    now: NOW,
  });
  await createRun(store.repo(OTHER_REPO), {
    repo: OTHER_REPO,
    sha: SHA,
    ref: "refs/heads/main",
    event: "push",
    pipeline: parsed.pipeline,
    createdBy: "octocat",
    now: NOW,
  });

  const enroute = {
    getRepository: async (key: string) => ({
      key,
      defaultBranch: "main",
      refs: [{ name: "refs/heads/main", objectId: SHA }],
    }),
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      keys: () => [OWN_REPO, OTHER_REPO],
      has: () => true,
      ready: () => true,
      noteDeleted: () => {},
      noteCreated: () => {},
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: SECRET,
    now: () => NOW,
  };

  const own = await store.repo(OWN_REPO).jobs.list();
  const foreign = await store.repo(OTHER_REPO).jobs.list();
  return {
    api: createApiV3(deps),
    jobs: own.map((job) => ({ id: job.id, name: job.name })),
    foreignJobs: foreign.map((job) => ({ id: job.id, name: job.name })),
  };
}

const post = (path: string, token: string, body?: unknown) =>
  new Request(`http://github.localhost${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("a capability over REST is bound to its job (0046)", () => {
  test("leases through the worker's credential and receives the capability", async () => {
    const { api } = await restHarness();
    const leased = await api.request(
      post(`/repos/${OWN_REPO}/runner/lease`, personToken(), { runner: "runner-1" }),
    );
    expect(leased.status).toBe(200);
    const body = (await leased.json()) as {
      job: { id: string; ref: string };
      capability?: { token: string; job_id: string; ref: string; ref_protected: boolean };
    };
    expect(body.capability).toBeDefined();

    const verified = await verifyToken(body.capability?.token ?? "", SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims.capability?.job).toBe(body.job.id);
    expect(verified.claims.capability?.repo).toBe(OWN_REPO);
    expect(body.capability?.job_id).toBe(body.job.id);
    // `main` is the default branch, so its jobs are "protected ref" jobs even with no rule.
    expect(body.capability?.ref_protected).toBe(true);
  });

  test("acts for its own job and is refused every other", async () => {
    const { api, jobs, foreignJobs } = await restHarness();
    const leased = await api.request(
      post(`/repos/${OWN_REPO}/runner/lease`, personToken(), { runner: "runner-1" }),
    );
    expect(leased.status).toBe(200);
    const body = (await leased.json()) as { job: { id: string }; capability: { token: string } };
    const credential = body.capability.token;
    const other = jobs.find((job) => job.id !== body.job.id);
    expect(other).toBeDefined();
    if (!other) return;

    expect(
      (
        await api.request(
          post(`/repos/${OWN_REPO}/runner/jobs/${body.job.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(200);
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/jobs/${body.job.id}/logs`, credential)))
        .status,
    ).toBe(204);

    // Another job in the same repository: 404, so a job id is not an oracle.
    expect(
      (
        await api.request(
          post(`/repos/${OWN_REPO}/runner/jobs/${other.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api.request(
          post(`/repos/${OWN_REPO}/runner/jobs/${other.id}/complete`, credential, {
            conclusion: "failure",
          }),
        )
      ).status,
    ).toBe(404);

    // Another repository's job — by its real id — is the same 404 a repository the
    // credential does not know gets. Both the foreign id and its own id are refused on
    // that repository, so the answer is about the repository, not an unknown job.
    const foreign = foreignJobs[0];
    expect(foreign).toBeDefined();
    if (!foreign) return;
    expect(
      (
        await api.request(
          post(`/repos/${OTHER_REPO}/runner/jobs/${foreign.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api.request(
          post(`/repos/${OTHER_REPO}/runner/jobs/${body.job.id}/heartbeat`, credential, {}),
        )
      ).status,
    ).toBe(404);

    // Leasing is the worker's own operation, and minting is a person's.
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/lease`, credential, {}))).status,
    ).toBe(403);
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/token`, credential, {}))).status,
    ).toBe(403);

    // The job it names is the one it can report; the result is recorded.
    const done = await api.request(
      post(`/repos/${OWN_REPO}/runner/jobs/${body.job.id}/complete`, credential, {
        conclusion: "success",
        exit_code: 0,
      }),
    );
    expect(done.status).toBe(200);
  });
});

// ── pre_receive: the CI push policy ───────────────────────────────────────

async function policyStore() {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  return { driver, policies: createCiPolicyStore({ driver, now: () => NOW }) };
}

function pushDeps(
  policies?: CiPushPolicyStore,
  protections: PolicyDeps["protections"] = () => [],
): DispatchDeps {
  return {
    authorize: { tokenSecret: SECRET },
    now: NOW,
    policy: {
      protections,
      defaultBranch: () => "main",
      publicUrl: "http://github.localhost",
      ...(policies ? { ciPushPolicy: (repoKey: string) => policies.get(repoKey) } : {}),
    },
  };
}

function preReceive(actor: string, commands: RefCommand[], deps: DispatchDeps, repoKey = OWN_REPO) {
  return dispatchHook(
    { kind: "pre_receive", repoKey, actor, commands, pushOptions: [], context: new Uint8Array(0) },
    deps,
  );
}

const create = (refname: string): RefCommand => ({ refname, newObjectId: NEW, force: false });
const update = (refname: string): RefCommand => ({
  refname,
  oldObjectId: OLD,
  newObjectId: NEW,
  force: false,
});

describe("a CI push meets branch protection and the policy (0046)", () => {
  test("a job on main publishes pages; a job on a branch may not", async () => {
    const { driver, policies } = await policyStore();
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );

    const deps = pushDeps(policies);
    const onMain = capabilityActor(claim({ ref: "refs/heads/main", refProtected: true }));
    const onBranch = capabilityActor(
      claim({ ref: "refs/heads/feature/x", refProtected: false, job: "job-2", jobName: "test" }),
    );

    expect(await preReceive(onMain, [create("refs/heads/pages")], deps)).toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );

    expect(await preReceive(onBranch, [create("refs/heads/pages")], deps)).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });

  test("a policy that does not name the target refuses it, including main", async () => {
    const { driver, policies } = await policyStore();
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    const deps = pushDeps(policies);
    const onMain = capabilityActor(claim({ ref: "refs/heads/main" }));

    const answer = await preReceive(onMain, [update("refs/heads/main")], deps);
    expect(answer).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/main", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });

  test("branch protection still decides first: CI is not a bypass", async () => {
    const { driver, policies } = await policyStore();
    // The policy would allow this target; protection refuses the ref. Protection wins.
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    const deps = pushDeps(policies, () => [
      {
        id: "pages",
        pattern: "refs/heads/pages",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: true,
        requireUpToDate: true,
        version: 1,
      },
    ]);
    const onMain = capabilityActor(claim({ ref: "refs/heads/main" }));

    expect(await preReceive(onMain, [update("refs/heads/pages")], deps)).toEqual(
      encodePreReceiveResponse([
        {
          refname: "refs/heads/pages",
          judgement: "JUDGEMENT_REFUSE",
          reason: "refs/heads/pages is protected: open a pull request",
        },
      ]),
    );
    driver.close();
  });

  test("no policy is deny-all, and a person's push is untouched", async () => {
    const { driver, policies } = await policyStore();
    const onMain = capabilityActor(claim({ ref: "refs/heads/main" }));

    // Wired store, no row: deny-all.
    expect(await preReceive(onMain, [create("refs/heads/pages")], pushDeps(policies))).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    // No store wired at all: still deny-all.
    expect(await preReceive(onMain, [create("refs/heads/pages")], pushDeps(undefined))).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    // A person pushing the same ref is judged by branch protection alone.
    expect(await preReceive("user-1", [create("refs/heads/pages")], pushDeps(policies))).toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });

  test("another repository's capability cannot push here", async () => {
    const { driver, policies } = await policyStore();
    await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    const foreign = capabilityActor(claim({ repo: OTHER_REPO }));
    expect(await preReceive(foreign, [create("refs/heads/pages")], pushDeps(policies))).not.toEqual(
      encodePreReceiveResponse([{ refname: "refs/heads/pages", judgement: "JUDGEMENT_ALLOW" }]),
    );
    driver.close();
  });
});

describe("the policy document", () => {
  test("refuses an unknown key rather than guessing what it meant", () => {
    expect(parseCiPushPolicy({ rules: [], allowAnywhere: true })).toBeUndefined();
    expect(
      parseCiPushPolicy({
        rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"], note: "x" }],
      }),
    ).toBeUndefined();
    expect(
      parseCiPushPolicy({ rules: [{ from: "main", to: ["refs/heads/pages"] }] }),
    ).toBeUndefined();
    expect(parseCiPushPolicy({ rules: [{ from: "refs/heads/main", to: [] }] })).toBeUndefined();
    expect(
      parseCiPushPolicy({ rules: [{ from: "refs/heads/*x", to: ["refs/heads/pages"] }] }),
    ).toBeUndefined();
  });

  test("delete and force-push are opt-in", async () => {
    const facts = claim({ ref: "refs/heads/main", refProtected: true });
    const policy = { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] };
    expect(
      judgeCiPush(policy, facts, {
        refname: "refs/heads/pages",
        oldObjectId: OLD,
        newObjectId: NEW,
        force: false,
      }).judgement,
    ).toBe("JUDGEMENT_ALLOW");
    expect(
      judgeCiPush(policy, facts, { refname: "refs/heads/pages", force: false }).judgement,
    ).toBe("JUDGEMENT_REFUSE");
    expect(
      judgeCiPush({ ...policy, allowDelete: true }, facts, {
        refname: "refs/heads/pages",
        force: false,
      }).judgement,
    ).toBe("JUDGEMENT_ALLOW");
    expect(
      judgeCiPush(policy, facts, {
        refname: "refs/heads/pages",
        oldObjectId: OLD,
        newObjectId: NEW,
        force: true,
      }).judgement,
    ).toBe("JUDGEMENT_REFUSE");
    expect(
      judgeCiPush({ ...policy, allowForce: true }, facts, {
        refname: "refs/heads/pages",
        oldObjectId: OLD,
        newObjectId: NEW,
        force: true,
      }).judgement,
    ).toBe("JUDGEMENT_ALLOW");
  });

  test("requireProtected uses the state bound into the capability", async () => {
    const policy = {
      rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"], requireProtected: true }],
    };
    expect(
      judgeCiPush(
        policy,
        claim({ ref: "refs/heads/main", refProtected: true }),
        update("refs/heads/pages"),
      ).judgement,
    ).toBe("JUDGEMENT_ALLOW");
    expect(
      judgeCiPush(
        policy,
        claim({ ref: "refs/heads/main", refProtected: false }),
        update("refs/heads/pages"),
      ).judgement,
    ).toBe("JUDGEMENT_REFUSE");
  });

  test("the store is compare-and-set, and removing a policy returns to deny-all", async () => {
    const { driver, policies } = await policyStore();
    const created = await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages"] }] },
      0,
    );
    expect(created.version).toBe(1);
    await expect(policies.put(OWN_REPO, { rules: [] }, 0)).rejects.toThrow();

    const updated = await policies.put(
      OWN_REPO,
      { rules: [{ from: "refs/heads/main", to: ["refs/heads/pages/*"] }], allowDelete: true },
      1,
    );
    expect(updated.version).toBe(2);
    expect(await policies.get(OWN_REPO)).toEqual({
      rules: [{ from: "refs/heads/main", to: ["refs/heads/pages/*"] }],
      allowDelete: true,
    });

    await policies.delete(OWN_REPO, 2);
    expect(await policies.get(OWN_REPO)).toBeUndefined();
    driver.close();
  });
});
