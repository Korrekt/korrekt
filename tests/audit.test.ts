import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { auditCsv, recordAudit, selectAudit } from "../src/lib/audit";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const dirs: string[] = [];

function store() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-audit-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("recordAudit", () => {
  test("stores an immutable record with the actor and target", async () => {
    const db = store();
    const record = await recordAudit(db, {
      at: NOW,
      actor: { sub: "user-1", login: "octocat" },
      action: "repo.create",
      scope: "acme/widgets",
      target: "acme/widgets",
      ip: "203.0.113.7",
      userAgent: "gh/2.45.0",
      detail: { private: true, default_branch: "main" },
    });

    expect(record?.version).toBe(1);
    expect(await db.audit.list()).toHaveLength(1);
    const stored = (await db.audit.list())[0]!;
    expect(stored.actor).toEqual({ sub: "user-1", login: "octocat" });
    expect(stored.detail).toEqual({ private: true, default_branch: "main" });
    expect(stored.ip).toBe("203.0.113.7");
  });

  test("refuses to store anything that looks like a credential", async () => {
    const db = store();
    await recordAudit(db, {
      at: NOW,
      action: "token.create",
      detail: {
        token: "k1.secret",
        secret: "shh",
        authorization: "Bearer abc",
        cookie: "session=1",
        privateKey: "----",
        days: 30,
        source: "browser",
      },
    });

    expect((await db.audit.list())[0]!.detail).toEqual({ days: 30, source: "browser" });
  });

  test("a failed append fails the action", async () => {
    const db = store();
    // A collection that cannot take writes is the shape of a full disk.
    const broken = {
      ...db,
      audit: {
        ...db.audit,
        put: async () => {
          throw new Error("disk full");
        },
      },
    } as typeof db;

    // 0038 reversed the old behaviour: a mutation that cannot be recorded does not
    // happen, so the caller must see the failure rather than a silent success.
    await expect(recordAudit(broken, { at: NOW, action: "repo.delete" })).rejects.toThrow(
      "disk full",
    );
  });

  test("caps a detail value rather than storing a paragraph", async () => {
    const db = store();
    await recordAudit(db, {
      at: NOW,
      action: "webhook.create",
      detail: { note: "x".repeat(500) },
    });
    expect((await db.audit.list())[0]!.detail?.note).toHaveLength(200);
  });
});

describe("selectAudit", () => {
  async function seedRecords() {
    return (
      await Promise.all([
        recordAudit(store(), {
          at: NOW,
          action: "repo.create",
          actor: { login: "a" },
          scope: "acme/one",
        }),
        recordAudit(store(), {
          at: NOW + 60,
          action: "repo.delete",
          actor: { login: "b" },
          scope: "acme/two",
        }),
        recordAudit(store(), {
          at: NOW + 120,
          action: "team.create",
          actor: { login: "a" },
          scope: "acme",
        }),
      ])
    ).map((record) => record!);
  }

  test("returns newest first", async () => {
    const records = await seedRecords();
    const result = selectAudit(records, {});
    expect(result.records.map((record) => record.action)).toEqual([
      "team.create",
      "repo.delete",
      "repo.create",
    ]);
  });

  test("filters by actor, action and window", async () => {
    const records = await seedRecords();
    expect(selectAudit(records, { actor: "a" }).total).toBe(2);
    expect(selectAudit(records, { action: "repo.delete" }).total).toBe(1);
    expect(selectAudit(records, { since: NOW + 60 }).total).toBe(2);
    expect(selectAudit(records, { until: NOW + 60 }).total).toBe(2);
  });

  test("paginates and caps the page size", async () => {
    const records = await seedRecords();
    const first = selectAudit(records, { perPage: 2 });
    expect(first.total).toBe(3);
    expect(first.records).toHaveLength(2);
    expect(selectAudit(records, { perPage: 2, page: 2 }).records).toHaveLength(1);
    expect(selectAudit(records, { perPage: 9999 }).perPage).toBe(200);
  });
});

describe("auditCsv", () => {
  test("writes a header and quotes fields that need it", async () => {
    const record = (await recordAudit(store(), {
      at: NOW,
      action: "repo.create",
      actor: { login: "octo,cat" },
      scope: "acme/x",
      target: 'a "quoted" target',
      detail: { private: true },
    }))!;

    const csv = auditCsv([record]);
    const [header, row] = csv.trim().split("\n");
    expect(header).toBe("at,actor,action,scope,target,ip,user_agent,detail");
    expect(row).toContain('"octo,cat"');
    expect(row).toContain('"a ""quoted"" target"');
    expect(row).toContain("repo.create");
  });
});

describe("an audit write that fails", () => {
  test("fails the action instead of letting it happen unrecorded", async () => {
    // 0038: a successful mutation with no record must not exist. The store here refuses
    // the audit write and nothing else, which is the narrowest possible failure.
    const db = store();
    const broken = {
      ...db,
      audit: {
        ...db.audit,
        put: async () => {
          throw new Error("store refused the write");
        },
      },
    } as typeof db;

    await expect(
      recordAudit(broken, {
        at: NOW,
        actor: { sub: "user-1", login: "octocat" },
        action: "repo.delete",
        scope: "acme/widgets",
      }),
    ).rejects.toThrow("store refused the write");
  });
});
