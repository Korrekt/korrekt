import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createIdentityService,
  IdentityError,
  RECOVERY_CODE_TTL_SECONDS,
  type IdentityMail,
} from "../src/identity/service";
import { createMemoryIdentityStore } from "../src/identity/store";
import { createJsonlStore } from "../src/store/store";
import type { Store } from "../src/store/types";

const NOW = 1_700_000_000;
const ORIGIN = "https://forge.example";
const ADMIN = { sub: "admin-1", login: "root" };

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      await store.close();
    } catch {
      // Already closed.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "korrekt-recovery-"));
  dirs.push(dataDir);
  const store = createJsonlStore({ dataDir, lock: false });
  stores.push(store);
  const clock = { now: NOW };
  const delivered: IdentityMail[] = [];
  const service = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now: () => clock.now,
    publicUrl: ORIGIN,
    deliver: (message) => {
      delivered.push(message);
    },
  });
  return { store, service, clock, delivered };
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

describe("recovery: email first", () => {
  test("redeems an emailed code once", async () => {
    const { store, service, delivered } = setup();
    await person(store, "alice", "alice@example.com");

    const asked = await service.requestRecoveryEmail("alice");
    expect(asked.sent).toBe(true);
    expect(delivered[0]?.purpose).toBe("recovery");

    const result = await service.redeemRecovery({
      login: "alice",
      code: delivered[0]?.code as string,
    });
    expect(result).toEqual({ login: "alice", method: "email" });

    const reuse = await refusal(
      service.redeemRecovery({ login: "alice", code: delivered[0]?.code as string }),
    );
    expect(reuse.code).toBe("invalid_code");
  });

  test("an expired email code falls through to an admin code", async () => {
    const { store, service, clock, delivered } = setup();
    await person(store, "alice", "alice@example.com");
    await service.requestRecoveryEmail("alice");
    const minted = await service.mintRecoveryCode({ login: "alice", actor: ADMIN });

    clock.now += 3_600;
    const result = await service.redeemRecovery({ login: "alice", code: minted.code });
    expect(result.method).toBe("admin");
    // The emailed code is still the one that was delivered, and it is not usable.
    expect(delivered).toHaveLength(1);
  });

  test("the email code is preferred when both exist", async () => {
    const { store, service, delivered } = setup();
    await person(store, "alice", "alice@example.com");
    await service.requestRecoveryEmail("alice");
    const minted = await service.mintRecoveryCode({ login: "alice", actor: ADMIN });

    const emailed = await service.redeemRecovery({
      login: "alice",
      code: delivered[0]?.code as string,
    });
    expect(emailed.method).toBe("email");

    // The admin code was not spent by the email path.
    const admin = await service.redeemRecovery({ login: "alice", code: minted.code });
    expect(admin.method).toBe("admin");
  });
});

describe("recovery: administrator-minted codes", () => {
  test("a minted code is single use", async () => {
    const { store, service } = setup();
    await person(store, "alice", "alice@example.com");
    const minted = await service.mintRecoveryCode({
      login: "alice",
      actor: ADMIN,
      reason: "lost phone",
    });
    expect(minted.code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    expect(minted.expiresAt).toBe(NOW + RECOVERY_CODE_TTL_SECONDS);

    expect(await service.redeemRecovery({ login: "alice", code: minted.code })).toEqual({
      login: "alice",
      method: "admin",
    });
    const reuse = await refusal(service.redeemRecovery({ login: "alice", code: minted.code }));
    expect(reuse.code).toBe("invalid_code");
  });

  test("a minted code expires", async () => {
    const { store, service, clock } = setup();
    await person(store, "alice", "alice@example.com");
    const minted = await service.mintRecoveryCode({ login: "alice", actor: ADMIN });
    clock.now += RECOVERY_CODE_TTL_SECONDS;

    const expired = await refusal(service.redeemRecovery({ login: "alice", code: minted.code }));
    expect(expired.code).toBe("expired_code");
  });

  test("a wrong code is refused and leaves the real one usable", async () => {
    const { store, service } = setup();
    await person(store, "alice", "alice@example.com");
    const minted = await service.mintRecoveryCode({ login: "alice", actor: ADMIN });

    const wrong = await refusal(
      service.redeemRecovery({ login: "alice", code: "AAAA-BBBB-CCCC-DDDD" }),
    );
    expect(wrong.code).toBe("invalid_code");

    expect((await service.redeemRecovery({ login: "alice", code: minted.code })).method).toBe(
      "admin",
    );
  });

  test("minting for an account that does not exist is a 404, not a code", async () => {
    const { service } = setup();
    const error = await refusal(service.mintRecoveryCode({ login: "ghost", actor: ADMIN }));
    expect(error.code).toBe("unknown_account");
    expect(error.status).toBe(404);
  });
});

describe("recovery: audit", () => {
  test("minting and redeeming are both recorded", async () => {
    const { store, service } = setup();
    await person(store, "alice", "alice@example.com");
    const minted = await service.mintRecoveryCode({
      login: "alice",
      actor: ADMIN,
      reason: "lost phone",
    });
    await service.redeemRecovery({ login: "alice", code: minted.code });

    const records = (await store.audit.list()).filter(
      (record) => record.action === "identity.recovery",
    );
    expect(records.some((record) => record.detail?.minted === true)).toBe(true);
    expect(records.some((record) => record.detail?.method === "admin")).toBe(true);
    expect(records.every((record) => record.target === "alice")).toBe(true);
  });

  test("an emailed recovery is recorded with its method", async () => {
    const { store, service, delivered } = setup();
    await person(store, "alice", "alice@example.com");
    await service.requestRecoveryEmail("alice");
    await service.redeemRecovery({ login: "alice", code: delivered[0]?.code as string });

    const records = (await store.audit.list()).filter(
      (record) => record.action === "identity.recovery" && record.detail?.method === "email",
    );
    expect(records).toHaveLength(1);
  });
});
