import { afterEach, describe, expect, test } from "bun:test";
import { auditStatement } from "../../src/store/sql-store";
import type { AuditRecord } from "../../src/store/types";
import { NOW, cleanup, harness } from "./fixtures";

afterEach(cleanup);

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
