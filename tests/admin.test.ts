import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import type { RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "admin-token-secret";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function token(groups: string[] = []): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}

const ADMIN = ["korrekt:admin"];

const get = (path: string, groups: string[] = ADMIN) =>
  new Request(`http://api.github.localhost${path}`, {
    headers: { authorization: `Bearer ${token(groups)}` },
  });

function repository(key: string, createdAt = NOW): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt,
    updatedAt: createdAt,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

/**
 * Two repositories in the store, one of them absent from the registry: the drift the
 * overview is supposed to surface. `widgets` carries the issue, run and job fixtures.
 */
async function fixture(options: { enrouteFails?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-admin-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  await store.repositories.put(repository("acme/widgets"), 0);
  await store.repositories.put(repository("acme/api", NOW - 1000), 0);

  await store.users.put(
    {
      id: "octocat",
      version: 1,
      login: "octocat",
      displayName: "Octo Cat",
      email: "octocat@example.com",
      emails: [
        {
          address: "octo@example.com",
          primary: true,
          verified: true,
          visibility: "public",
          addedAt: NOW,
        },
      ],
      updatedAt: NOW,
    },
    0,
  );

  await store.groups.put(
    {
      id: "acme",
      version: 1,
      key: "acme",
      name: "Acme",
      description: "The acme group",
      membershipSource: "korrekt",
      members: ["octocat", "hubot"],
      admins: ["octocat"],
      createdAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
    },
    0,
  );
  // A record written before the switch: absent means the IdP still decides.
  await store.groups.put(
    {
      id: "beta",
      version: 1,
      key: "beta",
      name: "Beta",
      description: "",
      createdAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
    },
    0,
  );

  await store.teams.put(
    {
      id: "acme/builders",
      version: 1,
      group: "acme",
      slug: "builders",
      name: "Builders",
      description: "",
      members: ["octocat"],
      maintainers: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );

  await store.sessions.put(
    {
      id: "session-1",
      version: 1,
      login: "octocat",
      createdAt: NOW - 50,
      lastSeenAt: NOW,
    },
    0,
  );

  const widgets = store.repo("acme/widgets");
  await widgets.issues.put(
    {
      id: "issue-1",
      version: 1,
      number: 1,
      title: "Broken",
      body: "",
      state: "open",
      locked: false,
      // `ghost` exists nowhere else: no profile, no repository, only this issue.
      author: { sub: "user-3", login: "ghost" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW - 500,
      updatedAt: NOW - 500,
    },
    0,
  );

  await widgets.runs.put(
    {
      id: "run-1",
      version: 1,
      repo: "acme/widgets",
      number: 7,
      sha: "a".repeat(40),
      ref: "refs/heads/main",
      event: "push",
      status: "queued",
      createdAt: NOW - 100,
      createdBy: "octocat",
      jobCount: 2,
    },
    0,
  );

  const job = (id: string, status: "queued" | "running", leaseExpiresAt?: number) => ({
    id,
    version: 1,
    repo: "acme/widgets",
    runId: "run-1",
    runNumber: 7,
    name: id,
    sha: "a".repeat(40),
    ref: "refs/heads/main",
    image: "alpine:3.20",
    steps: [{ run: "echo hi" }],
    env: {},
    needs: [],
    timeoutSeconds: 900,
    artifacts: [],
    status,
    attempts: 1,
    ...(leaseExpiresAt !== undefined ? { leaseExpiresAt } : {}),
  });
  await widgets.jobs.put(job("build", "queued"), 0);
  // Holding a lease that already expired: no worker will ever report it back.
  await widgets.jobs.put(job("lint", "running", NOW - 10), 0);

  const enroute = {
    async listRepositories() {
      if (options.enrouteFails) throw new Error("connect ECONNREFUSED enroute:50051");
      return { repositories: [], nextPageToken: "" };
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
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
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
  };

  return { api: createApiV3(deps), store, dir };
}

describe("the admin API", () => {
  test("every admin route is not found for a caller who is not an admin", async () => {
    const { api } = await fixture();
    const routes = [
      "/admin/overview",
      "/admin/users",
      "/admin/groups",
      "/admin/repositories",
      "/admin/status",
    ];

    for (const route of routes) {
      const response = await api.request(get(route, []));
      expect(response.status).toBe(404);
    }
  });

  test("the overview counts the store and reports drift against the registry", async () => {
    const { api, dir } = await fixture();
    const response = await api.request(get("/admin/overview"));
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;

    expect(body.version).toBe("3.13.0");
    expect(body.store.data_dir).toBe(dir);
    expect(body.store.corruption).toBeNull();
    expect(typeof body.store.bytes).toBe("number");

    // One row per collection the store writes, with the issue log sized from disk.
    const rows = new Map<string, { count: number; bytes: number }>(
      body.store.records.map((row: any) => [row.name, row]),
    );
    expect(rows.get("repositories")?.count).toBe(2);
    expect(rows.get("repository.issues")?.count).toBe(1);
    expect(rows.get("repository.issues")?.bytes).toBeGreaterThan(0);

    const sizes = body.store.records.map((row: any) => row.bytes as number);
    expect([...sizes].sort((left, right) => right - left)).toEqual(sizes);

    expect(body.counts.repositories).toBe(2);
    expect(body.counts.issues).toBe(1);
    expect(body.counts.runs).toEqual({ total: 1, queued: 1, running: 0, failed: 0 });
    expect(body.counts.jobs).toEqual({ total: 2, queued: 1, running: 1, failed: 0 });

    expect(body.queue).toEqual({
      queued: 1,
      running: 1,
      stalled: 1,
      oldest_queued_at: NOW - 100,
      oldest_queued_run: "acme/widgets#7",
    });

    // `acme/api` is in the store but not the registry; nothing is only in the registry.
    expect(body.registry.missing_from_git).toEqual(["acme/api"]);
    expect(body.registry.missing_from_store).toEqual([]);
    expect(body.registry.repositories).toBe(1);

    expect(body.enroute.reachable).toBe(true);
    expect(body.enroute.error).toBeNull();
    expect(typeof body.application.bun).toBe("string");
  });

  test("a repository list carries both presence flags", async () => {
    const { api } = await fixture();
    const listed = (await (await api.request(get("/admin/repositories"))).json()) as any[];
    const byKey = new Map(listed.map((row) => [row.key, row]));

    expect(byKey.get("acme/widgets")).toMatchObject({ git_present: true, store_present: true });
    expect(byKey.get("acme/api")).toMatchObject({ git_present: false, store_present: true });
  });

  test("an unreachable Enroute is reported, not thrown", async () => {
    const { api } = await fixture({ enrouteFails: true });
    const response = await api.request(get("/admin/overview"));
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;
    expect(body.enroute.reachable).toBe(false);
    expect(body.enroute.error).toContain("ECONNREFUSED");
  });

  test("the people listing includes a login that only exists as an issue author", async () => {
    const { api } = await fixture();
    const body = (await (await api.request(get("/admin/users"))).json()) as any;

    const byLogin = new Map(body.users.map((row: any) => [row.login, row]));
    expect(body.total_count).toBe(body.users.length);
    expect([...byLogin.keys()]).toContain("ghost");
    expect(byLogin.get("ghost")).toMatchObject({
      repositories: 0,
      sessions: 0,
      groups: [],
      teams: [],
      created_at: new Date((NOW - 500) * 1000).toISOString(),
    });

    expect(byLogin.get("octocat")).toMatchObject({
      name: "Octo Cat",
      emails: 2,
      primary_email: "octo@example.com",
      verified: true,
      groups: ["acme"],
      teams: ["acme/builders"],
      // `octocat` created both repositories but owns neither: the acme group does.
      repositories: 0,
      sessions: 1,
      created_at: new Date((NOW - 1000) * 1000).toISOString(),
    });
  });

  test("the group listing reports where membership comes from and what it holds", async () => {
    const { api } = await fixture();
    const body = (await (await api.request(get("/admin/groups"))).json()) as any;
    const byKey = new Map(body.groups.map((row: any) => [row.key, row]));

    expect(body.total_count).toBe(2);
    expect(byKey.get("acme")).toMatchObject({
      membership_source: "korrekt",
      members: 2,
      admins: 1,
      teams: 1,
      repositories: 2,
    });
    expect(byKey.get("beta")).toMatchObject({ membership_source: "idp", members: 0, admins: 0 });
  });

  // The timers run hourly, which is the right cadence but a bad way to find out whether a
  // pass does what the settings say. This is the same code path, from the same process.
  test("maintenance runs the retention pass and the reaper on demand", async () => {
    const { api, store } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/maintenance", {
        method: "POST",
        headers: { authorization: `Bearer ${token(ADMIN)}` },
      }),
    );
    expect(response.status).toBe(200);

    const body = (await response.json()) as any;
    expect(body.retention).toMatchObject({ repositories: expect.any(Number), runs: 0 });
    // The queued run keeps its jobs (retention never touches a live run), and the reaper
    // re-queues the job whose lease expired rather than leaving it running forever.
    expect(body.reap).toMatchObject({ requeued: 1 });
    expect((await store.repo("acme/widgets").jobs.get("lint"))?.status).toBe("queued");
  });

  test("maintenance is not found for a caller who is not an admin", async () => {
    const { api } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/maintenance", {
        method: "POST",
        headers: { authorization: `Bearer ${token([])}` },
      }),
    );
    expect(response.status).toBe(404);
  });
});

describe("admin diagnostics", () => {
  test("an administrator sees schema, queues and store health", async () => {
    const { api } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/diagnostics", {
        headers: { authorization: `Bearer ${token(ADMIN)}` },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      schema: { stored: number | null; corruption: string | null };
      queues: unknown[];
      store: unknown;
    };
    // The JSONL double has no schema to report; the shape is what the console reads.
    expect(body.schema.corruption).toBeNull();
    expect(Array.isArray(body.queues)).toBe(true);
    expect("stored" in body.schema).toBe(true);
  });

  test("nobody else can read it", async () => {
    const { api } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/diagnostics", {
        headers: { authorization: `Bearer ${token(["korrekt:acme:read"])}` },
      }),
    );
    expect(response.status).toBe(404);
  });
});
