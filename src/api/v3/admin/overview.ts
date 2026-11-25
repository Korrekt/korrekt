import type { Hono } from "hono";

import { retentionFromEnv } from "../../../ci/queue";
import { sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { probeEnroute } from "./probe";
import { globalRows, repoRows, repoStores, storeDir, treeBytes } from "./size";

export function registerAdminOverview(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
}
