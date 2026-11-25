import { createWebhookDispatcher } from "../../src/webhooks/deliver";
import { createWebhookQueue, type WebhookJob } from "../../src/webhooks/queue";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import { sqliteDriver } from "../../src/store/sql";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import type { Store, WebhookDeliveryRecord } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const SESSION_SECRET = "delivery-test-secret";
export const REPO = "acme/widgets";

export const closers: Array<() => void> = [];
export const servers: Array<{ stop(force?: boolean): void }> = [];

export function cleanup(): void {
  for (const server of servers.splice(0)) server.stop(true);
  for (const close of closers.splice(0)) close();
}

export interface Harness {
  sql: SqlStore;
  store: Store;
  clock: { now: number };
}

export async function harness(): Promise<Harness> {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "webhook-queue-test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });

  const clock = { now: NOW };
  const sql = await createSqlStore({ driver, now: () => clock.now });
  closers.push(() => sql.close());

  await sql.repositories.put(
    {
      id: REPO,
      key: REPO,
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

  // A hook the queue can resolve. The dispatcher is exercised separately; the queue must
  // still refuse to deliver for a hook that was deleted or paused.
  await sql.repo(REPO).webhooks.put(
    {
      id: "1",
      url: "http://127.0.0.1:1/hook",
      events: ["push"],
      active: true,
      secretCiphertext: "",
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    },
    0,
  );

  // The application passes a SqlStore where a Store is expected; proving it here keeps
  // the queue's runtime lease discovery honest.
  const store: Store = sql as unknown as Store;
  return { sql, store, clock };
}

export function job(overrides: Partial<WebhookJob> = {}): WebhookJob {
  return {
    deliveryId: "delivery-1",
    repo: REPO,
    webhookId: "1",
    event: "push",
    data: { ref: "refs/heads/main" },
    ...overrides,
  };
}

export function failure(
  status: number,
  extra: Partial<WebhookDeliveryRecord> = {},
): WebhookDeliveryRecord {
  return {
    id: `attempt-${status}`,
    webhookId: "1",
    event: "push",
    status,
    ok: false,
    durationMs: 1,
    requestBody: "{}",
    responseBody: "",
    createdAt: NOW,
    version: 1,
    ...extra,
  };
}

export function success(): WebhookDeliveryRecord {
  return { ...failure(202), ok: true, id: "attempt-ok" };
}
