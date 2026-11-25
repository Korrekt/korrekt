import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { mintCapability } from "../../src/ci/capability";
import { parsePipeline } from "../../src/ci/config";
import { createCiPolicyStore, type CiPushPolicyStore } from "../../src/ci/policy";
import { createRun } from "../../src/ci/queue";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { type AuthorizeCall, type RefCommand } from "../../src/enroute/hooks/codec";
import { dispatchHook, type DispatchDeps, type PolicyDeps } from "../../src/enroute/hooks/dispatch";
import { mintToken, type JobCapabilityClaim } from "../../src/enroute/hooks/token";
import { Reader } from "../../src/enroute/hooks/wire";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createJsonlStore } from "../../src/store/store";

export const SECRET = "ci-capability-secret";
export const NOW = 1_700_000_000;
export const OWN_REPO = "acme/widgets";
export const OTHER_REPO = "acme/gadgets";
export const SHA = "a".repeat(40);
export const OLD = "b".repeat(40);
export const NEW = "c".repeat(40);

export const FORBIDDEN = 2;

export function claim(overrides: Partial<JobCapabilityClaim> = {}): JobCapabilityClaim {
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

export function capability(overrides: Partial<JobCapabilityClaim> = {}, now = NOW) {
  return mintCapability({
    ...claim(overrides),
    secret: SECRET,
    login: "octocat",
    now,
    lifetimeSeconds: 300,
  });
}

// ── the Git path ──────────────────────────────────────────────────────────

export const bearer = (token: string) => [{ name: "authorization", value: `Bearer ${token}` }];
export const authorizeCall = (overrides: Partial<AuthorizeCall> = {}): AuthorizeCall => ({
  kind: "authorize",
  repoPath: `${OWN_REPO}.git`,
  access: "ACCESS_READ",
  headers: [],
  ...overrides,
});

export type Answer =
  | { kind: "granted"; repoKey: string; actor: string }
  | { kind: "denied"; denial: number }
  | { kind: "unknown" };

export function parseMessage(bytes: Uint8Array): Map<number, Uint8Array[]> {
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

export function answer(bytes: Uint8Array): Answer {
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

// ── the REST path ─────────────────────────────────────────────────────────

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function personToken(): string {
  return mintToken(
    { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"], exp: NOW + 3600, iat: NOW },
    SECRET,
  );
}

export async function restHarness(): Promise<{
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

export const post = (path: string, token: string, body?: unknown) =>
  new Request(`http://github.localhost${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

// ── pre_receive: the CI push policy ───────────────────────────────────────

export async function policyStore() {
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

export function pushDeps(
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

export function preReceive(
  actor: string,
  commands: RefCommand[],
  deps: DispatchDeps,
  repoKey = OWN_REPO,
) {
  return dispatchHook(
    { kind: "pre_receive", repoKey, actor, commands, pushOptions: [], context: new Uint8Array(0) },
    deps,
  );
}

export const create = (refname: string): RefCommand => ({
  refname,
  newObjectId: NEW,
  force: false,
});
export const update = (refname: string): RefCommand => ({
  refname,
  oldObjectId: OLD,
  newObjectId: NEW,
  force: false,
});
