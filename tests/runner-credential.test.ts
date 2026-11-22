import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import { parsePipeline } from "../src/ci/config";
import { createRun } from "../src/ci/queue";
import type { EnrouteClient } from "../src/enroute/api/client";
import { decideAuthorize } from "../src/enroute/hooks/authorize";
import type { AuthorizeCall } from "../src/enroute/hooks/codec";
import { mintToken, verifyToken } from "../src/enroute/hooks/token";
import { Reader } from "../src/enroute/hooks/wire";
import { createJsonlStore } from "../src/store/store";

const SECRET = "runner-credential-secret";
const NOW = 1_700_000_000;
const OWN_REPO = "acme/widgets";
const OTHER_REPO = "acme/gadgets";
const SHA = "a".repeat(40);

/** Denial codes, from the proto. */
const FORBIDDEN = 2;

/**
 * A runner credential as D43 describes it: one repository, no groups, and nothing else.
 * The claim is written here by hand rather than through a minter, so the test states the
 * shape the server has to recognise instead of trusting the same helper that mints it.
 */
function runnerToken(repo = OWN_REPO, overrides: Record<string, unknown> = {}): string {
  return mintToken(
    {
      sub: `runner:${repo}`,
      login: "runner-test",
      groups: [],
      runner: { repo },
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
      ...overrides,
    },
    SECRET,
  );
}

function personToken(groups: string[] = [`korrekt:acme:write`]): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    SECRET,
  );
}

// ── the hook path ──────────────────────────────────────────────────────────

const bearer = (token: string) => [{ name: "authorization", value: `Bearer ${token}` }];

const call = (overrides: Partial<AuthorizeCall> = {}): AuthorizeCall => ({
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

const first = (fields: Map<number, Uint8Array[]>, field: number): Uint8Array | undefined =>
  fields.get(field)?.[0];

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

/** The answer, read as the contract rather than byte for byte. */
function answer(bytes: Uint8Array): Answer {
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

describe("a runner credential on the Git path (D43)", () => {
  const deps = { tokenSecret: SECRET, repoExists: () => true };

  test("reads the one repository its claim names", async () => {
    const result = answer(
      await decideAuthorize(call({ headers: bearer(runnerToken()) }), deps, NOW),
    );

    expect(result).toEqual({
      kind: "granted",
      repoKey: OWN_REPO,
      actor: `runner:${OWN_REPO}`,
    });
  });

  test("is refused on any other repository, authenticated or not", async () => {
    const result = answer(
      await decideAuthorize(
        call({ repoPath: `${OTHER_REPO}.git`, headers: bearer(runnerToken()) }),
        deps,
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("cannot push, which is what stops a worker rewriting the source it tests", async () => {
    // `ACCESS_WRITE` is `receive-pack`: the ref advertisement and the push itself.
    const result = answer(
      await decideAuthorize(
        call({ access: "ACCESS_WRITE", headers: bearer(runnerToken()) }),
        deps,
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("an unspecified access is refused rather than guessed at", async () => {
    const result = answer(
      await decideAuthorize(
        call({ access: "ACCESS_UNSPECIFIED", headers: bearer(runnerToken()) }),
        deps,
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("a stored group roster cannot widen a runner credential", async () => {
    const result = answer(
      await decideAuthorize(
        call({ repoPath: `${OTHER_REPO}.git`, headers: bearer(runnerToken()) }),
        {
          tokenSecret: SECRET,
          repoExists: () => true,
          accessFor: () => ({
            writes: new Set(["acme"]),
            reads: new Set(["acme"]),
            admin: true,
          }),
        },
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("an ordinary token is unaffected: it still reads and writes", async () => {
    const headers = bearer(personToken());
    expect(answer(await decideAuthorize(call({ headers }), deps, NOW)).kind).toBe("granted");
    expect(
      answer(await decideAuthorize(call({ access: "ACCESS_WRITE", headers }), deps, NOW)).kind,
    ).toBe("granted");
  });
});

describe("the runner claim's shape", () => {
  const claims = (runner: unknown) =>
    verifyToken(
      mintToken(
        {
          sub: "runner:x",
          login: "runner-test",
          groups: [],
          runner,
          exp: NOW + 3600,
          iat: NOW,
          jti: crypto.randomUUID(),
        } as never,
        SECRET,
      ),
      SECRET,
      NOW,
    );

  test("a well-formed claim survives verification", async () => {
    expect((await claims({ repo: OWN_REPO })).ok).toBe(true);
  });

  test("an unparseable claim costs the token its validity, never widening it", async () => {
    for (const runner of [
      "acme/widgets",
      {},
      { repo: "" },
      { repo: "widgets" },
      { repo: "acme/widgets/extra" },
      { repo: "../etc" },
      { repo: "*/*" },
      { repo: OWN_REPO, admin: true },
      null,
    ]) {
      expect((await claims(runner)).ok).toBe(false);
    }
  });

  test("a runner credential carrying groups is not a credential at all", async () => {
    // Groups would mean write access to a group; a worker is not a person (D43).
    const both = mintToken(
      {
        sub: "runner:x",
        login: "runner-test",
        groups: ["korrekt:admin"],
        runner: { repo: OWN_REPO },
        exp: NOW + 3600,
        iat: NOW,
        jti: crypto.randomUUID(),
      },
      SECRET,
    );
    expect((await verifyToken(both, SECRET, NOW)).ok).toBe(false);
  });
});

describe("what a worker can tell about its own credential (D43)", () => {
  test("a runner token is recognisable, so the worker knows it has one repository", async () => {
    const { looksLikeRunnerToken } = await import("../src/auth/runner");

    expect(looksLikeRunnerToken(runnerToken())).toBe(true);
    expect(looksLikeRunnerToken(personToken())).toBe(false);
    for (const junk of ["", "k1", "k1.???", "not-a-token.!!!"]) {
      expect(looksLikeRunnerToken(junk)).toBe(false);
    }
  });

  test("the dev fallback mints a scoped credential, never an admin one", async () => {
    const { mintRunnerToken, RUNNER_TOKEN_MAX_LIFETIME_SECONDS } =
      await import("../src/auth/runner");

    const minted = mintRunnerToken({
      secret: SECRET,
      repo: OWN_REPO,
      now: NOW,
      lifetimeSeconds: RUNNER_TOKEN_MAX_LIFETIME_SECONDS * 10,
      jti: "jti-fixed",
    });

    const verified = await verifyToken(minted.token, SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims.runner).toEqual({ repo: OWN_REPO });
    expect(verified.claims.groups).toEqual([]);
    expect(verified.claims.jti).toBe("jti-fixed");
    // Capped, so a hand-set lifetime cannot mint a credential that outlives the policy.
    expect(verified.claims.exp).toBe(NOW + RUNNER_TOKEN_MAX_LIFETIME_SECONDS);
  });

  test("a claim that is not a repository key cannot be minted at all", async () => {
    const { mintRunnerToken } = await import("../src/auth/runner");

    for (const repo of ["", "widgets", "acme/widgets/extra", "../etc", "."]) {
      expect(() => mintRunnerToken({ secret: SECRET, repo, now: NOW })).toThrow();
    }
  });
});

// ── the REST path ──────────────────────────────────────────────────────────

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function app() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-runner-cred-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  for (const key of [OWN_REPO, OTHER_REPO]) {
    await store.repositories.put(
      {
        id: key,
        key,
        description: "",
        private: false,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      0,
    );
  }

  const parsed = parsePipeline(
    ["jobs:", "  build:", "    image: alpine:3.20", "    steps:", "      - run: echo hello"].join(
      "\n",
    ),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  for (const key of [OWN_REPO, OTHER_REPO]) {
    await createRun(store.repo(key), {
      repo: key,
      sha: SHA,
      ref: "refs/heads/main",
      event: "push",
      pipeline: parsed.pipeline,
      createdBy: "octocat",
      now: NOW,
    });
  }

  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        defaultBranch: "refs/heads/main",
        refs: [{ name: "refs/heads/main", objectId: SHA }],
      };
    },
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

  return { api: createApiV3(deps), store };
}

const post = (path: string, token: string, body?: unknown) =>
  new Request(`http://github.localhost${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("a runner credential over REST (D43)", () => {
  test("leases a job from its own repository", async () => {
    const { api } = await app();

    const leased = await api.request(post(`/repos/${OWN_REPO}/runner/lease`, runnerToken(), {}));

    expect(leased.status).toBe(200);
    const body = (await leased.json()) as { job: { name: string } };
    expect(body.job.name).toBe("build");
  });

  test("is refused, as not found, on a repository it is not scoped to", async () => {
    const { api } = await app();

    const leased = await api.request(post(`/repos/${OTHER_REPO}/runner/lease`, runnerToken(), {}));

    // 404 rather than 403: a worker must not be able to tell which other repositories
    // exist, and this route has no other answer to give.
    expect(leased.status).toBe(404);
  });

  test("cannot reach a person's route on its own repository", async () => {
    const { api } = await app();

    const response = await api.request(
      new Request(`http://github.localhost/repos/${OWN_REPO}/issues`, {
        headers: { authorization: `Bearer ${runnerToken()}` },
      }),
    );

    // Authenticated, and not allowed: 403 says so where 404 would pretend the repository
    // the helper names does not exist.
    expect(response.status).toBe(403);
    const body = (await response.json()) as { message: string; permission?: string };
    expect(body.message).toContain("runner");
    expect(body.permission).toBe("runner");
  });

  test("an ordinary write token is unaffected on both repositories", async () => {
    const { api } = await app();

    for (const key of [OWN_REPO, OTHER_REPO]) {
      const leased = await api.request(post(`/repos/${key}/runner/lease`, personToken(), {}));
      expect(leased.status).toBe(200);
    }
  });

  test("a repository admin can mint one, and the minted token is scoped", async () => {
    const { api } = await app();

    const minted = await api.request(
      post(`/repos/${OWN_REPO}/runner/token`, personToken(), { runner: "ip-10-0-0-7" }),
    );
    expect(minted.status).toBe(201);
    const body = (await minted.json()) as { token: string; repo: string; expires_at: string };
    expect(body.repo).toBe(OWN_REPO);

    const verified = await verifyToken(body.token, SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims.runner).toEqual({ repo: OWN_REPO });
    expect(verified.claims.groups).toEqual([]);
    expect(verified.claims.jti).toBeDefined();

    // The credential it handed out does the worker's job and nothing else.
    expect(
      (await api.request(post(`/repos/${OWN_REPO}/runner/lease`, body.token, {}))).status,
    ).toBe(200);
    expect(
      (await api.request(post(`/repos/${OTHER_REPO}/runner/lease`, body.token, {}))).status,
    ).toBe(404);
    expect(
      answer(
        await decideAuthorize(
          call({ access: "ACCESS_WRITE", headers: bearer(body.token) }),
          { tokenSecret: SECRET, repoExists: () => true },
          NOW,
        ),
      ),
    ).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("a runner credential cannot mint another one", async () => {
    const { api } = await app();

    const response = await api.request(post(`/repos/${OWN_REPO}/runner/token`, runnerToken(), {}));

    expect(response.status).toBe(403);
  });

  test("only the runner protocol is open to a runner credential", async () => {
    // Imported here so the rest of this file exercises behaviour rather than module loading.
    const { runnerProtocolPath } = await import("../src/auth/runner");

    for (const [method, path, allowed] of [
      ["POST", "/repos/acme/widgets/runner/lease", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/heartbeat", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/logs", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/complete", true],
      ["POST", "/api/v3/repos/acme/widgets/runner/jobs/j1/artifacts", true],
      ["GET", "/api/v3/repos/acme/widgets/runner/status", true],
      ["POST", "/api/v3/repos/acme/gadgets/runner/lease", false],
      ["POST", "/api/v3/repos/acme/widgets/runner/token", false],
      ["GET", "/api/v3/repos/acme/widgets/issues", false],
      ["GET", "/api/v3/user/repos", false],
      ["GET", "/api/v3/repos/acme/widgets/runner/lease", false],
      ["POST", "/api/v3/search/repositories", false],
    ] as const) {
      expect({ method, path, allowed: runnerProtocolPath(method, path, OWN_REPO) }).toEqual({
        method,
        path,
        allowed,
      });
    }
  });
});
