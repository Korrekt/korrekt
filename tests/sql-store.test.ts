import { afterEach, describe, expect, test } from "bun:test";

import { ConflictError, NotFoundError } from "../src/store/jsonl";
import { SchemaMismatchError, loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { auditStatement, createSqlStore, type SqlStore } from "../src/store/sql-store";
import type { AuditRecord, IssueRecord } from "../src/store/types";

const NOW = 1_700_000_000;

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function harness(): Promise<{ store: SqlStore; driver: ReturnType<typeof sqliteDriver> }> {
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

function issue(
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

function auditRecord(id: string): AuditRecord {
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

describe("SqlCollection", () => {
  test("round-trips a record and reports its version", async () => {
    const { store } = await harness();
    const issues = store.repo("acme/widgets").issues;
    const record = issue("1", 1, 1);

    expect(await issues.put(record, 0)).toEqual(record);
    expect(await issues.get("1")).toEqual(record);
    expect(await issues.has("1")).toBe(true);
    expect(await issues.has("2")).toBe(false);
    expect(await issues.size()).toBe(1);
    expect(await issues.nextVersion("1")).toBe(2);
  });

  test("a compare-and-set that loses is a conflict on put and on delete", async () => {
    const { store } = await harness();
    const issues = store.repo("acme/widgets").issues;

    await issues.put(issue("1", 1, 1), 0);

    // Another writer thinks the record does not exist yet.
    await expect(issues.put(issue("1", 1, 2), 0)).rejects.toBeInstanceOf(ConflictError);
    // The expected version matches but the record is not newer.
    await expect(issues.put(issue("1", 1, 1), 1)).rejects.toBeInstanceOf(ConflictError);
    // The record is newer but the writer saw an older version.
    await expect(issues.put(issue("1", 1, 3), 2)).rejects.toBeInstanceOf(ConflictError);

    await issues.put(issue("1", 1, 2), 1);
    expect((await issues.get("1"))?.version).toBe(2);

    await expect(issues.delete("1", 1)).rejects.toBeInstanceOf(ConflictError);
    await issues.delete("1", 2);
    expect(await issues.get("1")).toBeUndefined();
    expect(await issues.size()).toBe(0);
    await expect(issues.delete("1")).rejects.toBeInstanceOf(NotFoundError);
  });

  test("records are scoped to their repository key", async () => {
    const { store } = await harness();
    const first = store.repo("acme/first").issues;
    const second = store.repo("acme/second").issues;

    await first.put(issue("1", 1, 1), 0);
    await second.put(issue("1", 1, 1), 0);
    await second.put(issue("2", 2, 1), 0);

    expect((await first.list()).map((record) => record.id)).toEqual(["1"]);
    expect((await second.list()).map((record) => record.id)).toEqual(["1", "2"]);
  });

  test("lists in updated_at order with the id as a tiebreak", async () => {
    const { store } = await harness();
    const issues = store.repo("acme/widgets").issues;

    await issues.put(issue("b", 1, 1, { updatedAt: 2000 }), 0);
    await issues.put(issue("a", 2, 1, { updatedAt: 1000 }), 0);
    await issues.put(issue("c", 3, 1, { updatedAt: 2000 }), 0);

    expect((await issues.list()).map((record) => record.id)).toEqual(["a", "b", "c"]);
  });
});

describe("counters", () => {
  test("allocation returns 1 then 2, and concurrent calls cannot repeat a number", async () => {
    const { store } = await harness();
    const repo = store.repo("acme/widgets");

    expect(await repo.allocate("issue")).toBe(1);
    expect(await repo.allocate("issue")).toBe(2);

    const numbers = await Promise.all(Array.from({ length: 10 }, () => repo.allocate("issue")));
    expect([...numbers].sort((left, right) => left - right)).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);

    // Issues and pull requests share the sequence, as GitHub's do.
    expect(await repo.allocate("pull")).toBe(13);
    expect((await repo.counters.get("issue"))?.next).toBe(14);
  });
});

describe("audit", () => {
  test("append is the only path: a second write conflicts and delete is refused", async () => {
    const { store, driver } = await harness();
    const record = auditRecord("a-1");

    expect(await store.appendAudit(record)).toEqual(record);
    expect(await store.audit.get("a-1")).toEqual(record);

    await expect(store.audit.put(record, 0)).rejects.toBeInstanceOf(ConflictError);
    // Any non-zero expected version means "update", which audit never does.
    await expect(store.audit.put(record, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.appendAudit(record)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.audit.delete("a-1")).rejects.toBeInstanceOf(ConflictError);

    // The row itself never changed, which is what makes the record evidence.
    expect(await driver.query("SELECT action, detail FROM audit WHERE id = ?", ["a-1"])).toEqual([
      { action: "issue.lock", detail: JSON.stringify({ number: 1 }) },
    ]);
    expect(await store.audit.list()).toEqual([record]);
  });
});

describe("leases", () => {
  test("a claim is exclusive, expires and is reclaimable", async () => {
    const { store } = await harness();
    const lease = await store.leases.enqueue({
      kind: "merge",
      payload: JSON.stringify({ pull: 1 }),
      now: NOW,
    });

    const first = await store.leases.claim({
      kind: "merge",
      owner: "replica-a",
      now: NOW,
      ttlSeconds: 30,
    });
    expect(first?.id).toBe(lease.id);
    expect(first?.leaseOwner).toBe("replica-a");
    expect(first?.attempts).toBe(1);

    // The lease is held, so a second replica gets nothing rather than the same entry.
    expect(
      await store.leases.claim({ kind: "merge", owner: "replica-b", now: NOW, ttlSeconds: 30 }),
    ).toBeUndefined();
    expect(await store.leases.renew(lease.id, "replica-b", { now: NOW + 1, ttlSeconds: 30 })).toBe(
      false,
    );
    expect(await store.leases.renew(lease.id, "replica-a", { now: NOW + 10, ttlSeconds: 30 })).toBe(
      true,
    );

    expect(await store.leases.reap({ now: NOW + 100 })).toBe(1);
    const reclaimed = await store.leases.claim({
      kind: "merge",
      owner: "replica-b",
      now: NOW + 100,
      ttlSeconds: 30,
    });
    expect(reclaimed?.id).toBe(lease.id);
    expect(reclaimed?.attempts).toBe(2);

    expect(
      await store.leases.release(lease.id, "replica-b", { now: NOW + 101, state: "done" }),
    ).toBe(true);
    const released = await store.leases.get(lease.id);
    expect(released?.leaseOwner).toBeNull();
    expect(released?.state).toBe("done");
  });

  test("a named claim is exclusive to that row and survives another row's claim", async () => {
    const { store } = await harness();
    const named = await store.leases.enqueue({
      id: "merge_acme",
      kind: "merge",
      scope: "acme/widgets",
      payload: JSON.stringify({ pull: 7 }),
      now: NOW,
    });
    await store.leases.enqueue({
      kind: "merge",
      scope: "acme/widgets",
      payload: JSON.stringify({ pull: 8 }),
      now: NOW,
    });

    // Claiming by id must not pick up somebody else's row just because it is older.
    const mine = await store.leases.claimById(named.id, {
      owner: "replica-a",
      now: NOW,
      ttlSeconds: 30,
    });
    expect(mine?.id).toBe(named.id);
    expect(mine?.attempts).toBe(1);
    expect(
      await store.leases.claimById(named.id, { owner: "replica-b", now: NOW, ttlSeconds: 30 }),
    ).toBeUndefined();

    // Expiry is what lets the next replica take it, on the same row.
    expect(
      await store.leases.claimById(named.id, { owner: "replica-b", now: NOW + 31, ttlSeconds: 30 }),
    ).toMatchObject({ id: named.id, attempts: 2, leaseOwner: "replica-b" });

    // A named claim can also ask for a state, so a settled row is not re-executed even
    // once its lease has expired.
    expect(
      await store.leases.release(named.id, "replica-b", { state: "done", now: NOW + 32 }),
    ).toBe(true);
    expect(
      await store.leases.claimById(named.id, {
        owner: "replica-a",
        now: NOW + 100,
        state: "queued",
      }),
    ).toBeUndefined();
  });
});

describe("search", () => {
  test("the record, the search row and the FTS index move together", async () => {
    const { store, driver } = await harness();
    const issues = store.repo("acme/widgets").issues;

    await issues.put(
      issue("1", 1, 1, { title: "Widget explodes", body: "the widget exploded" }),
      0,
    );
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["explodes"]),
    ).toEqual([{ title: "Widget explodes" }]);
    expect(
      await driver.query("SELECT id FROM search WHERE kind = ? AND scope = ?", [
        "issues",
        "acme/widgets",
      ]),
    ).toEqual([{ id: "1" }]);

    await issues.put(issue("1", 1, 2, { title: "Widget fixed", body: "repaired and calm" }), 1);
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["explodes"]),
    ).toEqual([]);
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["fixed"]),
    ).toEqual([{ title: "Widget fixed" }]);

    await issues.delete("1", 2);
    expect(await driver.query("SELECT id FROM search WHERE id = ?", ["1"])).toEqual([]);
    expect(
      await driver.query("SELECT title FROM search_fts WHERE search_fts MATCH ?", ["fixed"]),
    ).toEqual([]);
  });
});

describe("the schema gate", () => {
  test("refuses a driver whose schema is not the one this binary speaks", async () => {
    const driver = sqliteDriver();
    await expect(
      createSqlStore({ driver, now: () => NOW, expectedVersion: EXPECTED_SCHEMA_VERSION }),
    ).rejects.toBeInstanceOf(SchemaMismatchError);
    driver.close();
  });
});

describe("leases need an owner", () => {
  test("claiming without an owner is a bug, not an empty queue", async () => {
    const driver = sqliteDriver();
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });
    const store = await createSqlStore({ driver, now: () => NOW });
    await expect(
      store.leases.claim({ kind: "mail", owner: "", now: NOW } as never),
    ).rejects.toThrow("a lease claim needs an owner");
    await store.close();
  });
});

describe("read consistency follows the decision", () => {
  test("access-deciding collections read at the leader; the rest may be stale", async () => {
    const base = sqliteDriver();
    const levels: Array<{ sql: string; level: string }> = [];
    const driver: typeof base = {
      ...base,
      query: (sql, params, level = "strong") => {
        levels.push({ sql, level });
        return base.query(sql, params, level);
      },
    };
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });
    const store = await createSqlStore({ driver, now: () => NOW });

    await store.users.list();
    await store.notifications.list();

    const levelFor = (kind: string) =>
      levels.filter((entry) => entry.sql.includes("FROM records")).at(-1)?.level;
    const userRead = levels.find((entry) => entry.sql.includes("FROM records"));
    expect(userRead?.level).toBe("strong");
    // The last read is notifications, which does not decide anything.
    expect(levelFor("")).toBe("weak");
    await store.close();
  });
});

describe("full-text search", () => {
  test("indexes on write and finds by term, scoped by kind", async () => {
    const { store } = await harness();
    await store.repositories.put(
      {
        id: "acme/widgets",
        key: "acme/widgets",
        description: "Widgets, sprockets and gaskets",
        homepage: "",
        topics: ["hardware"],
        private: false,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      undefined,
    );
    const hits = await store.search({ terms: ["sprockets"], kinds: ["repositories"] });
    expect(hits).toEqual([{ kind: "repositories", scope: "", id: "acme/widgets" }]);

    // A term that is not there returns nothing rather than everything.
    expect(await store.search({ terms: ["unobtainium"] })).toEqual([]);
    // Punctuation is quoted, not interpreted as FTS syntax.
    expect(await store.search({ terms: ['sprockets" OR "x'] })).toEqual([]);
    await store.close();
  });

  test("a deleted or no-longer-searchable record leaves the index", async () => {
    const { store } = await harness();
    const record = {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "sprockets",
      homepage: "",
      topics: [],
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    };
    await store.repositories.put(record, undefined);
    expect(await store.search({ terms: ["sprockets"] })).toHaveLength(1);
    await store.repositories.delete("acme/widgets");
    expect(await store.search({ terms: ["sprockets"] })).toEqual([]);
    await store.close();
  });
});

describe("0038 — a change and its record are one write", () => {
  test("an audit row that cannot be written leaves the change unwritten", async () => {
    const { store } = await harness();
    const record = {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "",
      homepage: "",
      topics: [],
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    };
    await store.repositories.put(record, 0);

    const audit: AuditRecord = {
      id: "audit-1",
      version: 1,
      at: NOW,
      actor: { sub: "user-1", login: "octocat" },
      action: "repo.update",
      scope: "acme/widgets",
      target: "acme/widgets",
    };
    // The first write succeeds; the second collides on the audit id, which is the
    // narrowest way to make the record fail while the change itself would succeed.
    await store.appendAudit(audit);

    const collection = store.repositories as unknown as {
      putWith(record: unknown, version: number, extra: unknown[]): Promise<unknown>;
    };
    await expect(
      collection.putWith({ ...record, version: 2, private: true }, 1, [auditStatement(audit)]),
    ).rejects.toThrow();

    const after = await store.repositories.get("acme/widgets");
    expect(after?.version).toBe(1);
    expect(after?.private).toBe(false);
    await store.close();
  });
});
