import type { Hono } from "hono";

import { reapAll, retentionFromEnv, runRetention } from "../../../ci/queue";
import { visibilityOf } from "../../../store/types";
import { apiUrl, sendJson, type ApiDeps, type ApiEnv } from "../helpers";

export function registerAdminStatus(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
}
