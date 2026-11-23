import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Hono } from "hono";

import { reapAll, retentionFromEnv, runRetention } from "../../ci/queue";
import { config } from "../../config";
import { auditCsv, selectAudit, type AuditQuery } from "../../lib/audit";
import { membershipSource } from "../../policy/access";
import { type RepoStore, visibilityOf } from "../../store/types";
import {
  accessOf,
  apiUrl,
  auditRequest,
  putWithAudit,
  isAdmin,
  iso,
  ownerOf,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

/**
 * Query-string to filter. `since` and `until` accept a unix timestamp or anything
 * `Date.parse` understands, because a person typing a date into a URL should not have to
 * convert it to epoch seconds first.
 */
export function queryFrom(query: Record<string, string | undefined>): AuditQuery {
  const instant = (value: string | undefined): number | undefined => {
    if (!value) return undefined;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return Math.floor(numeric);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
  };
  const numeric = (value: string | undefined): number | undefined => {
    if (!value) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
  };
  return {
    ...(query.actor ? { actor: query.actor } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...(query.scope ? { scope: query.scope } : {}),
    ...(instant(query.since) !== undefined ? { since: instant(query.since) } : {}),
    ...(instant(query.until) !== undefined ? { until: instant(query.until) } : {}),
    ...(numeric(query.per_page) !== undefined ? { perPage: numeric(query.per_page) } : {}),
    ...(numeric(query.page) !== undefined ? { page: numeric(query.page) } : {}),
  };
}

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

/** Size of one file, or zero when nobody has written to that collection yet. */
function fileBytes(path: string): number {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

/**
 * Bytes under a directory, counted by walking it and never following a symlink: a link
 * out of the data volume would count bytes that are not this deployment's, and a link
 * back into it would count them twice.
 */
function treeBytes(dir: string): number {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }

  let total = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += treeBytes(path);
    else if (entry.isFile()) total += fileBytes(path);
  }
  return total;
}

/**
 * The store's directory. It does not expose the path it was built with, so this is the
 * parent of the one directory it does expose — the same value production passes as
 * `KORREKT_DATA_DIR`, and the only one that stays correct when a test uses a temporary
 * directory.
 */
function storeDir(deps: ApiDeps): string {
  try {
    return dirname(deps.store.avatarDir());
  } catch {
    return config.dataDir;
  }
}

/** `owner/name` is exactly two safe segments; anything else has no directory to size. */
function repoFileBytes(dir: string, key: string, file: string): number {
  const segments = key.split("/");
  if (
    segments.length !== 2 ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\\"),
    )
  ) {
    return 0;
  }
  return fileBytes(join(dir, ...segments, file));
}

interface SizeRow {
  name: string;
  count: number;
  bytes: number;
}

/**
 * One file per collection, so an operator can see which log is growing. The store reads
 * these names from `src/store/store.ts`; a rename there must move here too.
 */
async function globalRows(deps: ApiDeps, dir: string): Promise<SizeRow[]> {
  const store = deps.store;
  return [
    {
      name: "repositories",
      file: "repositories.jsonl",
      count: (await store.repositories.list()).length,
    },
    {
      name: "revocations",
      file: "revocations.jsonl",
      count: (await store.revocations.list()).length,
    },
    {
      name: "notifications",
      file: "notifications.jsonl",
      count: (await store.notifications.list()).length,
    },
    { name: "users", file: "users.jsonl", count: (await store.users.list()).length },
    { name: "groups", file: "groups.jsonl", count: (await store.groups.list()).length },
    { name: "teams", file: "teams.jsonl", count: (await store.teams.list()).length },
    {
      name: "deviceCodes",
      file: "device-codes.jsonl",
      count: (await store.deviceCodes.list()).length,
    },
    { name: "audit", file: "audit.jsonl", count: (await store.audit.list()).length },
    { name: "outbox", file: "outbox.jsonl", count: (await store.outbox.list()).length },
    { name: "avatars", file: "avatars.jsonl", count: (await store.avatars.list()).length },
    { name: "sessions", file: "sessions.jsonl", count: (await store.sessions.list()).length },
    { name: "follows", file: "follows.jsonl", count: (await store.follows.list()).length },
    {
      name: "groupWebhooks",
      file: "group-webhooks.jsonl",
      count: (await store.groupWebhooks.list()).length,
    },
    {
      name: "groupWebhookDeliveries",
      file: "group-webhook-deliveries.jsonl",
      count: (await store.groupWebhookDeliveries.list()).length,
    },
  ].map(({ name, file, count }) => ({ name, count, bytes: fileBytes(join(dir, file)) }));
}

/** The per-repository buckets `store.repo(key)` holds, aggregated across repositories. */
const REPO_BUCKETS: Array<{
  name: string;
  file: string;
  count: (repo: RepoStore) => Promise<number>;
}> = [
  {
    name: "issues",
    file: "issues.jsonl",
    count: async (repo) => (await repo.issues.list()).length,
  },
  {
    name: "comments",
    file: "comments.jsonl",
    count: async (repo) => (await repo.comments.list()).length,
  },
  { name: "pulls", file: "pulls.jsonl", count: async (repo) => (await repo.pulls.list()).length },
  {
    name: "reviews",
    file: "reviews.jsonl",
    count: async (repo) => (await repo.reviews.list()).length,
  },
  {
    name: "reviewComments",
    file: "review-comments.jsonl",
    count: async (repo) => (await repo.reviewComments.list()).length,
  },
  {
    name: "labels",
    file: "labels.jsonl",
    count: async (repo) => (await repo.labels.list()).length,
  },
  {
    name: "milestones",
    file: "milestones.jsonl",
    count: async (repo) => (await repo.milestones.list()).length,
  },
  {
    name: "protections",
    file: "protections.jsonl",
    count: async (repo) => (await repo.protections.list()).length,
  },
  { name: "stars", file: "stars.jsonl", count: async (repo) => (await repo.stars.list()).length },
  {
    name: "watches",
    file: "watches.jsonl",
    count: async (repo) => (await repo.watches.list()).length,
  },
  {
    name: "releases",
    file: "releases.jsonl",
    count: async (repo) => (await repo.releases.list()).length,
  },
  {
    name: "webhooks",
    file: "webhooks.jsonl",
    count: async (repo) => (await repo.webhooks.list()).length,
  },
  {
    name: "webhookDeliveries",
    file: "webhook-deliveries.jsonl",
    count: async (repo) => (await repo.webhookDeliveries.list()).length,
  },
  {
    name: "mergeQueue",
    file: "merge-queue.jsonl",
    count: async (repo) => (await repo.mergeQueue.list()).length,
  },
  {
    name: "checkRuns",
    file: "check-runs.jsonl",
    count: async (repo) => (await repo.checkRuns.list()).length,
  },
  {
    name: "statuses",
    file: "statuses.jsonl",
    count: async (repo) => (await repo.statuses.list()).length,
  },
  { name: "runs", file: "runs.jsonl", count: async (repo) => (await repo.runs.list()).length },
  { name: "jobs", file: "jobs.jsonl", count: async (repo) => (await repo.jobs.list()).length },
  {
    name: "artifacts",
    file: "artifacts.jsonl",
    count: async (repo) => (await repo.artifacts.list()).length,
  },
  {
    name: "counters",
    file: "counters.jsonl",
    count: async (repo) => (await repo.counters.list()).length,
  },
];

async function repoRows(dir: string, repos: RepoStore[]): Promise<SizeRow[]> {
  return Promise.all(
    REPO_BUCKETS.map(async (bucket) => {
      const counts = await Promise.all(repos.map((repo) => bucket.count(repo)));
      return {
        name: `repository.${bucket.name}`,
        count: counts.reduce((total, count) => total + count, 0),
        bytes: repos.reduce((total, repo) => total + repoFileBytes(dir, repo.key, bucket.file), 0),
      };
    }),
  );
}

/** Every repository the store knows, opened for reading. One that cannot be opened is
 * skipped rather than failing the whole report over a bad key. */
async function repoStores(deps: ApiDeps): Promise<RepoStore[]> {
  const stores: RepoStore[] = [];
  for (const meta of await deps.store.repositories.list()) {
    try {
      stores.push(deps.store.repo(meta.key));
    } catch {
      // A key that is not a safe path cannot have a directory.
    }
  }
  return stores;
}

/**
 * Whether Enroute answers, measured here rather than inferred from the registry: the
 * registry keeps its last good answer through an outage (D10), so a ready registry can
 * be an old one, and "is it reachable right now" is the question this panel asks.
 *
 * One bounded page, not `registry.refresh()`: the point is a round trip, and listing
 * every repository would make the probe cost grow with the deployment.
 */
async function probeEnroute(deps: ApiDeps): Promise<{
  endpoint: string;
  reachable: boolean;
  latency_ms: number | null;
  error: string | null;
}> {
  const endpoint = config.grpcAddress;
  const started = performance.now();
  try {
    await deps.enroute.listRepositories({ limit: 1 });
    return {
      endpoint,
      reachable: true,
      latency_ms: Math.round(performance.now() - started),
      error: null,
    };
  } catch (failure) {
    return {
      endpoint,
      reachable: false,
      latency_ms: Math.round(performance.now() - started),
      error: (failure as Error).message,
    };
  }
}

export function registerAdminRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.use("/admin/*", async (c, next) => {
    if (!isAdmin(await accessOf(c))) {
      return c.json({ message: "Not Found" }, 404);
    }
    await next();
  });

  api.get("/admin/status", async (c) =>
    sendJson(c, {
      repositories: (await deps.store.repositories.list()).length,
      revocations: (await deps.store.revocations.list()).length,
      notifications: (await deps.store.notifications.list()).length,
      corruption: deps.store.corruption() ?? null,
      registry: {
        ready: deps.registry.ready(),
        repositories: deps.registry.keys().length,
        error: deps.registry.lastError() ?? null,
      },
      version: deps.ghesVersion,
      url: apiUrl(deps, "/admin/status"),
    }),
  );

  /**
   * What an operator needs when something is slow: the schema this process speaks and the
   * store holds, what is queued and how old, and what the store says about itself.
   *
   * Deliberately read-only and derived: no store mutation, no secret, nothing that a
   * console page could not render.
   */
  api.get("/admin/diagnostics", async (c) => {
    const store = deps.store as {
      leases?: {
        list(filter?: {
          state?: string;
        }): Promise<Array<{ kind: string; state: string; created_at: number }>>;
      };
      schemaVersion?: () => Promise<number>;
    };

    let queues: Array<{ kind: string; state: string; count: number; oldest_age_seconds: number }> =
      [];
    if (store.leases) {
      const rows = await store.leases.list();
      const grouped = new Map<
        string,
        { kind: string; state: string; count: number; oldest: number }
      >();
      for (const row of rows) {
        const key = `${row.kind}:${row.state}`;
        const entry = grouped.get(key) ?? {
          kind: row.kind,
          state: row.state,
          count: 0,
          oldest: row.created_at,
        };
        entry.count += 1;
        entry.oldest = Math.min(entry.oldest, row.created_at);
        grouped.set(key, entry);
      }
      queues = [...grouped.values()].map((entry) => ({
        kind: entry.kind,
        state: entry.state,
        count: entry.count,
        oldest_age_seconds: Math.max(0, deps.now() - entry.oldest),
      }));
    }

    return sendJson(c, {
      schema: {
        stored: store.schemaVersion ? await store.schemaVersion() : null,
        corruption: deps.store.corruption() ?? null,
      },
      queues,
      store: deps.storeStatus ? await deps.storeStatus().catch(() => null) : null,
    });
  });

  api.get("/admin/repositories", async (c) =>
    sendJson(
      c,
      (await deps.store.repositories.list()).map((repository) => ({
        key: repository.key,
        description: repository.description,
        private: visibilityOf(repository) !== "public",
        visibility: visibilityOf(repository),
        archived: repository.archived,
        default_branch: repository.defaultBranch,
        created_at: repository.createdAt,
        updated_at: repository.updatedAt,
        created_by: repository.createdBy.login,
        // Both flags are reported even though the store copy always exists: the point of
        // the pair is the row where they disagree, which is drift an operator has to see.
        git_present: deps.registry.has(repository.key),
        store_present: true,
        url: apiUrl(deps, `/repos/${repository.key}`),
      })),
    ),
  );

  /**
   * Run the housekeeping timers now: the retention pass and the reaper (docs/admin/operations.md).
   *
   * The timers run hourly because that is the right cadence, not because an operator should
   * have to wait an hour to see what a pass would do. This is the same code path the timers
   * call, with the same logging, so a run here is not a rehearsal — and it costs nothing
   * when there is nothing to prune.
   */
  api.post("/admin/maintenance", async (c) => {
    const at = deps.now();
    const retention = await runRetention(deps.store, at, retentionFromEnv());
    const reap = await reapAll(deps.store, { now: at, publicUrl: deps.publicUrl });
    return sendJson(c, { at, retention, reap });
  });

  /**
   * The read-only instance report: what is here, how much disk it takes, and whether the
   * two places that hold the repository list still agree. Every section degrades on its
   * own — an unreachable Enroute or an unreadable file is an `error` string, never a
   * failed request, because a status page that 500s is a status page nobody trusts.
   */
  api.get("/admin/overview", async (c) => {
    const now = deps.now();
    const dir = storeDir(deps);
    const repos = await repoStores(deps);

    const records = [...(await globalRows(deps, dir)), ...(await repoRows(dir, repos))].sort(
      (left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name),
    );

    const runs = (await Promise.all(repos.map((repo) => repo.runs.list()))).flat();
    const jobs = (await Promise.all(repos.map((repo) => repo.jobs.list()))).flat();
    const artifacts = (await Promise.all(repos.map((repo) => repo.artifacts.list()))).flat();
    const withStatus = (items: Array<{ status: string }>, status: string) =>
      items.filter((item) => item.status === status).length;

    // The cache, not Enroute itself: a registry that has never loaded reports every
    // stored repository as missing from Git, which is exactly the uncertainty the panel
    // should show rather than hide.
    const storeKeys = new Set((await deps.store.repositories.list()).map((meta) => meta.key));
    const registryKeys = new Set(deps.registry.keys());
    const missingFromGit = [...storeKeys].filter((key) => !registryKeys.has(key)).sort();
    const missingFromStore = [...registryKeys].filter((key) => !storeKeys.has(key)).sort();

    const oldestQueued = runs
      .filter((run) => run.status === "queued")
      .sort((left, right) => left.createdAt - right.createdAt)[0];

    const issueCount = (await Promise.all(repos.map((repo) => repo.issues.list()))).reduce(
      (total, items) => total + items.length,
      0,
    );
    const pullCount = (await Promise.all(repos.map((repo) => repo.pulls.list()))).reduce(
      (total, items) => total + items.length,
      0,
    );
    const repoWebhookCount = (await Promise.all(repos.map((repo) => repo.webhooks.list()))).reduce(
      (total, items) => total + items.length,
      0,
    );

    return sendJson(c, {
      version: deps.ghesVersion,
      application: {
        uptime_seconds: Math.floor(process.uptime()),
        started_at: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        bun: Bun.version,
        pid: process.pid,
      },
      store: {
        data_dir: dir,
        corruption: deps.store.corruption() ?? null,
        bytes: treeBytes(dir),
        records,
      },
      registry: {
        ready: deps.registry.ready(),
        repositories: registryKeys.size,
        error: deps.registry.lastError() ?? null,
        missing_from_git: missingFromGit,
        missing_from_store: missingFromStore,
      },
      enroute: await probeEnroute(deps),
      counts: {
        users: (await deps.store.users.list()).length,
        groups: (await deps.store.groups.list()).length,
        teams: (await deps.store.teams.list()).length,
        repositories: storeKeys.size,
        issues: issueCount,
        pulls: pullCount,
        runs: {
          total: runs.length,
          queued: withStatus(runs, "queued"),
          running: withStatus(runs, "running"),
          failed: withStatus(runs, "failure"),
        },
        jobs: {
          total: jobs.length,
          queued: withStatus(jobs, "queued"),
          running: withStatus(jobs, "running"),
          failed: withStatus(jobs, "failure"),
        },
        notifications: (await deps.store.notifications.list()).length,
        // Group webhooks fire for every repository the group owns, so an operator
        // counting "webhooks" means both kinds.
        webhooks: repoWebhookCount + (await deps.store.groupWebhooks.list()).length,
        revocations: (await deps.store.revocations.list()).length,
        sessions: (await deps.store.sessions.list()).length,
        artifacts: {
          count: artifacts.length,
          bytes: artifacts.reduce((total, artifact) => total + artifact.sizeBytes, 0),
        },
        audit: (await deps.store.audit.list()).length,
      },
      queue: {
        queued: withStatus(jobs, "queued"),
        running: withStatus(jobs, "running"),
        // A job holding a lease that expired is the case the reaper will pick up; a
        // running job with no lease at all is one no worker will ever report, so both
        // are stalled from an operator's point of view.
        stalled: jobs.filter((job) => job.status === "running" && (job.leaseExpiresAt ?? 0) <= now)
          .length,
        oldest_queued_at: oldestQueued?.createdAt ?? null,
        oldest_queued_run: oldestQueued ? `${oldestQueued.repo}#${oldestQueued.number}` : null,
      },
      // The pass itself runs in the writer's timer, so the page can only report what it is
      // configured to do; reporting it is how an operator confirms the settings arrived.
      retention: retentionFromEnv(),
    });
  });

  /**
   * Everyone this deployment has ever seen, not only everyone with a profile record: a
   * login that exists solely as an issue author still owns content, and an admin asking
   * who is here should not have to cross-reference two pages.
   */
  api.get("/admin/users", async (c) => {
    const store = deps.store;
    const repos = await repoStores(deps);

    const seen = new Map<string, { name?: string; firstSeen: number }>();
    const note = (login: string | undefined, name?: string, at?: number): void => {
      if (!login) return;
      const current = seen.get(login);
      if (!current) {
        seen.set(login, {
          ...(name ? { name } : {}),
          firstSeen: at ?? Number.POSITIVE_INFINITY,
        });
        return;
      }
      if (!current.name && name) current.name = name;
      if (at !== undefined && at < current.firstSeen) current.firstSeen = at;
    };

    for (const record of await store.users.list()) note(record.login, record.displayName);
    for (const meta of await store.repositories.list()) {
      note(meta.createdBy.login, meta.createdBy.name, meta.createdAt);
    }
    for (const repo of repos) {
      for (const issue of await repo.issues.list()) {
        note(issue.author.login, issue.author.name, issue.createdAt);
      }
      for (const pull of await repo.pulls.list()) {
        note(pull.author.login, pull.author.name, pull.createdAt);
      }
    }
    for (const group of await store.groups.list()) {
      for (const login of group.members ?? []) note(login);
      for (const login of group.admins ?? []) note(login);
    }

    const sessions = new Map<string, number>();
    for (const session of await store.sessions.list()) {
      sessions.set(session.login, (sessions.get(session.login) ?? 0) + 1);
      note(session.login, undefined, session.createdAt);
    }

    const owned = new Map<string, number>();
    for (const meta of await store.repositories.list()) {
      const owner = ownerOf(meta.key);
      owned.set(owner, (owned.get(owner) ?? 0) + 1);
    }

    const groupsByLogin = new Map<string, string[]>();
    for (const group of await store.groups.list()) {
      for (const login of new Set([...(group.members ?? []), ...(group.admins ?? [])])) {
        groupsByLogin.set(login, [...(groupsByLogin.get(login) ?? []), group.key]);
      }
    }

    const teamsByLogin = new Map<string, string[]>();
    for (const team of await store.teams.list()) {
      for (const login of new Set([...team.members, ...team.maintainers])) {
        teamsByLogin.set(login, [...(teamsByLogin.get(login) ?? []), `${team.group}/${team.slug}`]);
      }
    }

    const users = (
      await Promise.all(
        [...seen.entries()].map(async ([login, evidence]) => {
          const profile = await store.users.get(login);
          const addresses = profile?.emails ?? [];
          const accountEmailIsListed =
            profile?.email !== undefined &&
            addresses.some((address) => address.address === profile.email);
          // The account-level address is the one the IdP asserted, which is why it counts
          // as an address even when nobody has verified it through the mail flow.
          const primary =
            addresses.find((address) => address.primary) ??
            (profile?.email && !accountEmailIsListed
              ? { address: profile.email, verified: false }
              : undefined);

          return {
            login,
            name: profile?.displayName || evidence.name || null,
            emails: addresses.length + (accountEmailIsListed || !profile?.email ? 0 : 1),
            primary_email: primary?.address ?? null,
            verified: primary?.verified ?? false,
            groups: (groupsByLogin.get(login) ?? []).sort(),
            teams: (teamsByLogin.get(login) ?? []).sort(),
            repositories: owned.get(login) ?? 0,
            sessions: sessions.get(login) ?? 0,
            // The store keeps no join date. The earliest thing it saw this login do is the
            // closest honest answer, and null when nothing about them carried a timestamp.
            created_at: Number.isFinite(evidence.firstSeen) ? iso(evidence.firstSeen) : null,
            url: apiUrl(deps, `/users/${login}`),
          };
        }),
      )
    ).sort((left, right) => left.login.localeCompare(right.login));

    return sendJson(c, { total_count: users.length, users });
  });

  api.get("/admin/groups", async (c) => {
    const teams = await deps.store.teams.list();
    const repositories = await deps.store.repositories.list();

    const groups = (await deps.store.groups.list())
      .map((group) => ({
        key: group.key,
        name: group.name,
        description: group.description,
        // The same helper the teams routes use (D36): a record written before the switch
        // existed reads as `idp`, so this panel cannot disagree with the access decisions.
        membership_source: membershipSource(group),
        members: group.members?.length ?? 0,
        admins: group.admins?.length ?? 0,
        teams: teams.filter((team) => team.group === group.key).length,
        repositories: repositories.filter((meta) => ownerOf(meta.key) === group.key).length,
        url: apiUrl(deps, `/orgs/${group.key}`),
      }))
      .sort((left, right) => left.key.localeCompare(right.key));

    return sendJson(c, { total_count: groups.length, groups });
  });

  api.get("/admin/revocations", async (c) =>
    sendJson(
      c,
      (await deps.store.revocations.list()).map((revocation) => ({
        jti: revocation.id,
        sub: revocation.sub,
        exp: revocation.exp,
        revoked_at: revocation.revokedAt,
        reason: revocation.reason ?? null,
      })),
    ),
  );

  api.post("/admin/revocations", async (c) => {
    const body = await readJson(c);
    const jti = typeof body?.jti === "string" ? body.jti.trim() : "";
    if (!body || !jti) return unprocessable(c, "jti is required.");
    if (await deps.store.revocations.has(jti)) {
      return c.json({ message: "That token is already revoked." }, 409);
    }
    // Revocation and its record in one write (0038). A revocation nobody can attribute
    // is the case the audit log exists for.
    await putWithAudit(
      c,
      deps,
      deps.store.revocations,
      {
        id: jti,
        sub: typeof body.sub === "string" ? body.sub : "",
        exp: typeof body.exp === "number" ? body.exp : deps.now() + 86_400,
        revokedAt: deps.now(),
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        version: 1,
      },
      0,
      {
        action: "admin.revoke",
        claims: c.get("claims"),
        target: jti,
        detail: { subject: typeof body.sub === "string" ? body.sub : "" },
      },
    );
    return sendJson(c, { jti, revoked: true }, 201);
  });

  api.delete("/admin/revocations/:jti", async (c) => {
    const jti = c.req.param("jti");
    const record = await deps.store.revocations.get(jti);
    if (record) await deps.store.revocations.delete(record.id, record.version);
    return c.body(null, 204);
  });

  // D36: newest first, filtered, and exportable. A record is evidence, so the CSV carries
  // the same fields the JSON does rather than a summary of them.
  api.get("/admin/audit", async (c) => {
    const result = selectAudit(await deps.store.audit.list(), queryFrom(c.req.query()));
    if (c.req.query("format") === "csv") {
      return c.body(auditCsv(result.records), 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="audit-log.csv"',
      });
    }
    return sendJson(c, {
      total_count: result.total,
      page: result.page,
      per_page: result.perPage,
      audit_log: result.records,
    });
  });

  /**
   * The mail delivery log (D37). Queued, sent and failed, newest first: an operator asking
   * "did the invitation go out" should not have to read the journal.
   */
  api.get("/admin/mail", async (c) => {
    const status = c.req.query("status");
    const records = (await deps.store.outbox.list())
      .filter((record) => !status || record.status === status)
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 200);
    return sendJson(c, {
      queue: {
        queued: (await deps.store.outbox.list()).filter((r) => r.status === "queued").length,
        sent: (await deps.store.outbox.list()).filter((r) => r.status === "sent").length,
        failed: (await deps.store.outbox.list()).filter((r) => r.status === "failed").length,
      },
      messages: records,
    });
  });

  api.get("/admin/health", (c) =>
    sendJson(c, {
      registry: deps.registry.ready(),
      registry_error: deps.registry.lastError() ?? null,
      corruption: deps.store.corruption() ?? null,
    }),
  );
}
