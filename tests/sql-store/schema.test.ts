import { afterEach, describe, expect, test } from "bun:test";
import { SchemaMismatchError, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore } from "../../src/store/sql-store";
import { NOW, cleanup } from "./fixtures";

afterEach(cleanup);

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
