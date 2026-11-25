import { ConflictError, NotFoundError } from "../../src/store/jsonl";
import { SchemaMismatchError, loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { auditStatement, createSqlStore, type SqlStore } from "../../src/store/sql-store";
import type { AuditRecord, IssueRecord } from "../../src/store/types";

export const NOW = 1_700_000_000;

export const closers: Array<() => void> = [];

export function cleanup(): void {
  for (const close of closers.splice(0)) close();
}

export async function harness(): Promise<{
  store: SqlStore;
  driver: ReturnType<typeof sqliteDriver>;
}> {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());
  return { store, driver };
}

export function issue(
  id: string,
  number: number,
  version: number,
  fields: { title?: string; body?: string; updatedAt?: number } = {},
): IssueRecord {
  return {
    id,
    version,
    number,
    title: fields.title ?? `Issue ${number}`,
    body: fields.body ?? "",
    state: "open",
    locked: false,
    author: { sub: "user-1", login: "octocat" },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: 1000,
    updatedAt: fields.updatedAt ?? 1000,
  };
}

export function auditRecord(id: string): AuditRecord {
  return {
    id,
    version: 1,
    at: NOW,
    actor: { sub: "user-1", login: "octocat" },
    action: "issue.lock",
    scope: "acme/widgets",
    target: "acme/widgets#1",
    detail: { number: 1 },
  };
}
