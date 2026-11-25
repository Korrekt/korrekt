import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonlStore } from "../../src/store/store";
import { createIdentityService } from "../../src/identity/service";
import { createSqlIdentityStore } from "../../src/identity/store";
import { loadMigrations } from "../../src/store/migrate";
import { sqliteDriver } from "../../src/store/sql";
import {
  NOW,
  ORIGIN,
  assertionResponse,
  challengeOf,
  dirs,
  es256Credential,
  register,
  stores,
} from "./fixtures";

describe("passkeys: the SQL store", () => {
  test("a credential registered through SQL is listed and asserts", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-passkeys-sql-"));
    dirs.push(dataDir);
    const store = createJsonlStore({ dataDir, lock: false });
    stores.push(store);

    const migration = loadMigrations().find((entry) => entry.version === 5);
    expect(migration?.name).toBe("0005-identity.sql");
    const driver = sqliteDriver(":memory:");
    await driver.batch((migration?.statements ?? []).map((statement) => ({ sql: statement })));

    const clock = { now: NOW };
    const service = createIdentityService({
      store,
      identity: createSqlIdentityStore(driver),
      now: () => clock.now,
      publicUrl: ORIGIN,
    });

    const fixture = await es256Credential();
    const view = await register(service, "alice", fixture, "SQL laptop");
    expect((await service.listPasskeys("alice"))[0]?.name).toBe("SQL laptop");

    const begin = await service.beginPasskeyAssertion("alice");
    const result = await service.finishPasskeyAssertion({
      challengeId: begin.challengeId,
      credential: await assertionResponse({
        fixture,
        challenge: challengeOf(begin.options),
        login: "alice",
        counter: 2,
      }),
    });
    expect(result.login).toBe("alice");
    const listed = await service.listPasskeys("alice");
    expect(listed[0]?.id).toBe(view.id);
    expect(listed[0]?.lastUsedAt).toBe(NOW);
    driver.close();
  });
});
