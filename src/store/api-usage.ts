/**
 * API budgets are store rows (0069).
 *
 * A fixed window is `(principals, resource) -> (window_start, used)`, and one request is
 * one conditional upsert. That shape is what makes it safe with any number of replicas:
 * the leader serialises the row, so two simultaneous requests at the edge cannot both
 * read `limit - 1` and both be told yes. A read-then-write would.
 *
 * The denial path writes nothing. `DO UPDATE ... WHERE used < limit` matches no row once
 * the budget is spent, and `RETURNING` therefore comes back empty. A flood of refused
 * requests cannot grow the counter past the limit or need a correction later.
 */

import type { SqlDriver } from "./sql";
import type { ApiUsageStore, UsageCharge, UsageWindow } from "./types";

interface UsageRow {
  window_start: number;
  used: number;
}

export function windowStart(now: number, windowSeconds: number): number {
  return Math.floor(now / windowSeconds) * windowSeconds;
}

function window(row: UsageRow | undefined, input: UsageCharge, allowed: boolean): UsageWindow {
  const start = windowStart(input.now, input.windowSeconds);
  const used = row && Number(row.window_start) === start ? Number(row.used) : 0;
  const clamped = Math.min(Math.max(used, 0), input.limit);
  return {
    limit: input.limit,
    used: clamped,
    remaining: Math.max(0, input.limit - clamped),
    reset: start + input.windowSeconds,
    windowStart: start,
    allowed,
  };
}

export function createApiUsageStore(driver: SqlDriver): ApiUsageStore {
  return {
    async charge(input) {
      const start = windowStart(input.now, input.windowSeconds);
      const rows = await driver.executeRows<UsageRow>(
        `INSERT INTO api_usage (principal, resource, window_start, used)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(principal, resource) DO UPDATE SET
           window_start = excluded.window_start,
           used = CASE
             WHEN api_usage.window_start = excluded.window_start THEN api_usage.used + 1
             ELSE 1
           END
         WHERE api_usage.window_start <> excluded.window_start OR api_usage.used < ?
         RETURNING window_start, used`,
        [input.principal, input.resource, start, input.limit],
      );
      const row = rows[0];
      // No row means the condition refused the update: the budget was already spent.
      return row
        ? window(row, input, true)
        : window({ window_start: start, used: input.limit }, input, false);
    },

    async peek(input) {
      const start = windowStart(input.now, input.windowSeconds);
      // Strong: a follower that has not applied the latest charge would report a budget
      // the caller has already spent, and `/rate_limit` would contradict its own headers.
      const rows = await driver.query<UsageRow>(
        "SELECT window_start, used FROM api_usage WHERE principal = ? AND resource = ?",
        [input.principal, input.resource],
        "strong",
      );
      return window(rows[0], input, true);
    },
  };
}

/**
 * The same rules over a Map. It exists for the JSONL store the hook-only tests use and
 * for a deployment with no registry, where there is no counter table to write. It is not
 * a replica-safe budget and must never be wired where one is expected (0069).
 */
export function createMemoryApiUsageStore(): ApiUsageStore {
  const windows = new Map<string, UsageRow>();
  const key = (principal: string, resource: string) => `${principal}\u0000${resource}`;

  return {
    async charge(input) {
      const start = windowStart(input.now, input.windowSeconds);
      const id = key(input.principal, input.resource);
      const current = windows.get(id);
      if (!current || Number(current.window_start) !== start) {
        windows.set(id, { window_start: start, used: 1 });
        return window({ window_start: start, used: 1 }, input, true);
      }
      if (Number(current.used) >= input.limit) {
        return window({ window_start: start, used: input.limit }, input, false);
      }
      current.used = Number(current.used) + 1;
      return window(current, input, true);
    },

    async peek(input) {
      const id = key(input.principal, input.resource);
      return window(windows.get(id), input, true);
    },
  };
}
