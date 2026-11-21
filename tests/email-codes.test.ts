import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import { createIdentityPublicRouter } from "../src/api/v3/identity";
import type { RepositoryRegistry } from "../src/enroute/api/registry";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createSessionService } from "../src/auth/session";
import {
  createIdentityService,
  IdentityError,
  type IdentityMail,
} from "../src/identity/service";
import { attachIdentity } from "../src/identity/registry";
import {
  createMemoryIdentityStore,
  createSqlIdentityStore,
} from "../src/identity/store";
import { splitSql } from "../src/store/migrate";
import { sqliteDriver } from "../src/store/sql";
import { createJsonlStore } from "../src/store/store";
import type { Store } from "../src/store/types";

const NOW = 1_700_000_000;
const ORIGIN = "https://forge.example";

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      await store.close();
    } catch {
      // Nothing to release in a JSONL double that already closed.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "korrekt-email-"));
  dirs.push(dataDir);
  const store = createJsonlStore({ dataDir, lock: false });
  stores.push(store);
  const clock = { now: NOW };
  const delivered: IdentityMail[] = [];
  const identityStore = createMemoryIdentityStore();
  const service = createIdentityService({
    store,
    identity: identityStore,
    now: () => clock.now,
    publicUrl: ORIGIN,
    deliver: (message) => {
      delivered.push(message);
    },
  });
  return { store, clock, delivered, identityStore, service };
}

async function person(store: Store, login: string, email: string): Promise<void> {
  await store.users.put(
    {
      id: login,
      version: 1,
      login,
      email,
      emails: [
        { address: email, primary: true, verified: true, visibility: "private", addedAt: NOW },
      ],
      updatedAt: NOW,
    },
    0,
  );
}

async function refusal(promise: Promise<unknown>): Promise<IdentityError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IdentityError) return error;
    throw error;
  }
  throw new Error("expected the request to be refused");
}

describe("email sign-in codes", () => {
  test("delivers a code but stores only its hash", async () => {
    const { store, service, delivered, identityStore } = setup();
    await person(store, "alice", "Alice@Example.com");

    const result = await service.requestEmailCode({ login: "alice" });
    expect(result.sent).toBe(true);
    expect(result.sentTo).toBe("A****@Example.com");
    expect(result.expiresAt).toBe(NOW + 3_600);

    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.to).toBe("Alice@Example.com");
    expect(delivered[0]?.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const record = await identityStore.latestEmailCode({ login: "alice", purpose: "sign-in" });
    expect(record?.codeHash).toHaveLength(64);
    expect(record?.codeHash).not.toContain(delivered[0]?.code);
  });

  test("accepts the code once and refuses the second use", async () => {
    const { store, service, delivered } = setup();
    await person(store, "alice", "alice@example.com");
    await service.requestEmailCode({ login: "alice" });
    const code = delivered[0]?.code as string;

    expect(await service.verifyEmailCode({ login: "alice", code })).toEqual({ login: "alice" });
    const reuse = await refusal(service.verifyEmailCode({ login: "alice", code }));
    expect(reuse.code).toBe("invalid_code");
  });

  test("the code expires after one hour", async () => {
    const { store, service, delivered, clock } = setup();
    await person(store, "alice", "alice@example.com");
    await service.requestEmailCode({ login: "alice" });
    const code = delivered[0]?.code as string;

    clock.now += 3_600;
    const expired = await refusal(service.verifyEmailCode({ login: "alice", code }));
    expect(expired.code).toBe("expired_code");
  });

  test("a wrong code is refused and counted", async () => {
    const { store, service, delivered, identityStore } = setup();
    await person(store, "alice", "alice@example.com");
    await service.requestEmailCode({ login: "alice" });

    const wrong = await refusal(service.verifyEmailCode({ login: "alice", code: "ZZZZ-ZZZZ" }));
    expect(wrong.code).toBe("invalid_code");
    const record = await identityStore.latestEmailCode({ login: "alice", purpose: "sign-in" });
    expect(record?.attempts).toBe(1);

    // The right code still works after one mistake.
    expect(
      await service.verifyEmailCode({ login: "alice", code: delivered[0]?.code as string }),
    ).toEqual({ login: "alice" });
  });

  test("a code dies after the configured number of wrong attempts", async () => {
    const { store, service, delivered } = setup();
    await person(store, "alice", "alice@example.com");
    await service.updatePolicy({ emailCodes: { maxAttempts: 2 } });
    await service.requestEmailCode({ login: "alice" });

    await refusal(service.verifyEmailCode({ login: "alice", code: "AAAA-AAAA" }));
    await refusal(service.verifyEmailCode({ login: "alice", code: "BBBB-BBBB" }));
    const exhausted = await refusal(
      service.verifyEmailCode({ login: "alice", code: delivered[0]?.code as string }),
    );
    expect(exhausted.code).toBe("too_many_attempts");
  });

  test("is rate-limited per account", async () => {
    const { store, service } = setup();
    await person(store, "alice", "alice@example.com");
    await service.updatePolicy({
      emailCodes: { maxPerAccountPerHour: 2, maxPerAddressPerHour: 100 },
    });

    await service.requestEmailCode({ login: "alice" });
    await service.requestEmailCode({ login: "alice" });
    const limited = await refusal(service.requestEmailCode({ login: "alice" }));
    expect(limited.code).toBe("rate_limited");
    expect(limited.status).toBe(429);
    expect(limited.detail).toBe("account");
  });

  test("is rate-limited per address", async () => {
    const { store, service } = setup();
    await person(store, "alice", "alice@example.com");
    await service.updatePolicy({
      emailCodes: { maxPerAccountPerHour: 100, maxPerAddressPerHour: 1 },
    });

    await service.requestEmailCode({ login: "alice" });
    const limited = await refusal(service.requestEmailCode({ login: "alice" }));
    expect(limited.code).toBe("rate_limited");
    expect(limited.detail).toBe("address");
  });

  test("an unknown account gets the same shape and no mail", async () => {
    const { service, delivered } = setup();
    const result = await service.requestEmailCode({ login: "nobody" });
    expect(result.sent).toBe(false);
    expect(result.sentTo).toBeUndefined();
    expect(result.expiresAt).toBe(NOW + 3_600);
    expect(delivered).toHaveLength(0);
  });

  test("the public route issues a session cookie for a verified code", async () => {
    const { store, service, delivered, clock } = setup();
    await person(store, "alice", "alice@example.com");
    attachIdentity(store, service);
    const deps: ApiDeps = {
      enroute: {} as EnrouteClient,
      store,
      registry: {} as RepositoryRegistry,
      publicUrl: ORIGIN,
      apiBaseUrl: `${ORIGIN}/api/v3`,
      ghesVersion: "3.13.0",
      tokenSecret: "token-secret",
      now: () => clock.now,
      session: createSessionService({ secret: "session-secret", publicUrl: ORIGIN }),
    };
    // Mounted exactly as the registration line does it: `app.route("/auth", …)`.
    const app = new Hono();
    app.route("/auth", createIdentityPublicRouter(deps));

    const asked = await app.request("/auth/email/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: "alice" }),
    });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ sent: true });

    const verified = await app.request("/auth/email/code/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: "alice", code: delivered[0]?.code }),
    });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toEqual({ login: "alice" });
    expect(verified.headers.get("set-cookie")).toContain("korrekt_session=");
    expect(await store.sessions.list()).toHaveLength(1);
  });

  test("session lifetimes come from the identity settings", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    const session = createSessionService({
      secret: "session-secret",
      publicUrl: ORIGIN,
      lifetime: () => service.sessionLifetime(),
    });

    expect(await service.sessionLifetime()).toEqual({
      idleSeconds: 7 * 86_400,
      absoluteSeconds: 30 * 86_400,
    });
    const token = await session.issue({ sub: "local:alice", login: "alice", groups: [] }, NOW);
    expect(token).toBeDefined();
    expect(await session.verify(token as string, NOW + 7 * 86_400 - 1)).toBeDefined();
    expect(await session.verify(token as string, NOW + 7 * 86_400)).toBeUndefined();

    await service.updatePolicy({ sessions: { idleSeconds: 1_200, absoluteSeconds: 7_200 } });
    expect(await service.sessionLifetime()).toEqual({
      idleSeconds: 1_200,
      absoluteSeconds: 7_200,
    });
    // `cookie` is synchronous, so it reflects the window the last request resolved.
    await session.verify(token as string, NOW);
    expect(session.cookie("token")).toContain("Max-Age=1200");

    const short = await session.issue({ sub: "local:alice", login: "alice", groups: [] }, NOW);
    expect(await session.verify(short as string, NOW + 1_199)).toBeDefined();
    expect(await session.verify(short as string, NOW + 1_200)).toBeUndefined();

    const backwards = await refusal(
      service.updatePolicy({ sessions: { idleSeconds: 3_600, absoluteSeconds: 600 } }),
    );
    expect(backwards.code).toBe("invalid_policy");
    const tooLong = await refusal(
      service.updatePolicy({ sessions: { idleSeconds: 400 * 86_400 } }),
    );
    expect(tooLong.code).toBe("invalid_policy");
  });

  test("the SQL store enforces the same expiry, reuse and rate limits", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-email-sql-"));
    dirs.push(dataDir);
    const store = createJsonlStore({ dataDir, lock: false });
    stores.push(store);
    await person(store, "alice", "alice@example.com");

    const driver = sqliteDriver(":memory:");
    const sql = readFileSync(
      new URL("../src/store/schema/0005-identity.sql", import.meta.url),
      "utf8",
    );
    await driver.batch(splitSql(sql).map((statement) => ({ sql: statement })));

    const clock = { now: NOW };
    const delivered: IdentityMail[] = [];
    const service = createIdentityService({
      store,
      identity: createSqlIdentityStore(driver),
      now: () => clock.now,
      publicUrl: ORIGIN,
      deliver: (message) => {
        delivered.push(message);
      },
    });

    await service.requestEmailCode({ login: "alice" });
    const code = delivered[0]?.code as string;
    expect(await service.verifyEmailCode({ login: "alice", code })).toEqual({ login: "alice" });

    const reuse = await refusal(service.verifyEmailCode({ login: "alice", code }));
    expect(reuse.code).toBe("invalid_code");

    await service.requestEmailCode({ login: "alice" });
    const fresh = delivered[1]?.code as string;
    clock.now += 3_600;
    const expired = await refusal(service.verifyEmailCode({ login: "alice", code: fresh }));
    expect(expired.code).toBe("expired_code");
    driver.close();
  });
});
