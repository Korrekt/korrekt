import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createIdentityService,
  DEVICE_CODE_TTL_SECONDS,
  IdentityError,
  RECOVERY_CODE_TTL_SECONDS,
} from "../src/identity/service";
import { createMemoryIdentityStore } from "../src/identity/store";
import { createJsonlStore } from "../src/store/store";
import type { Store } from "../src/store/types";

const NOW = 1_700_000_000;
const ORIGIN = "https://forge.example";
const ADMIN = { sub: "admin-1", login: "root" };
const ALICE = { sub: "user-2", login: "alice" };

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
  const dataDir = mkdtempSync(join(tmpdir(), "korrekt-sign-in-codes-"));
  dirs.push(dataDir);
  const store = createJsonlStore({ dataDir, lock: false });
  stores.push(store);
  const clock = { now: NOW };
  const service = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now: () => clock.now,
    publicUrl: ORIGIN,
  });
  return { store, service, clock };
}

async function person(store: Store, login: string): Promise<void> {
  await store.users.put({ id: login, version: 1, login, updatedAt: NOW }, 0);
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

describe("a one-time code minted by a signed-in device", () => {
  test("is short-lived, single-use, and redeems as a device code", async () => {
    const { store, service } = setup();
    await person(store, "alice");

    const minted = await service.mintSignInCode({ login: "alice", actor: ALICE });
    expect(minted.code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    expect(minted.expiresAt).toBe(NOW + DEVICE_CODE_TTL_SECONDS);

    expect(await service.redeemSignInCode({ login: "alice", code: minted.code })).toEqual({
      login: "alice",
      method: "device",
    });
    const reuse = await refusal(service.redeemSignInCode({ login: "alice", code: minted.code }));
    expect(reuse.code).toBe("invalid_code");
  });

  test("expires after its window, not the administrator's day", async () => {
    const { store, service, clock } = setup();
    await person(store, "alice");
    const minted = await service.mintSignInCode({ login: "alice", actor: ALICE });

    clock.now += DEVICE_CODE_TTL_SECONDS;
    const expired = await refusal(service.redeemSignInCode({ login: "alice", code: minted.code }));
    expect(expired.code).toBe("expired_code");
  });
});

describe("a one-time code minted by an administrator", () => {
  test("lives a day and redeems as an administrator's code", async () => {
    const { store, service } = setup();
    await person(store, "alice");
    const minted = await service.mintSignInCode({
      login: "alice",
      actor: ADMIN,
      reason: "lost phone",
    });
    expect(minted.expiresAt).toBe(NOW + RECOVERY_CODE_TTL_SECONDS);

    expect(await service.redeemSignInCode({ login: "alice", code: minted.code })).toEqual({
      login: "alice",
      method: "admin",
    });
  });

  test("minting for an account that does not exist is a 404, not a code", async () => {
    const { service } = setup();
    const error = await refusal(service.mintSignInCode({ login: "ghost", actor: ADMIN }));
    expect(error.code).toBe("unknown_account");
    expect(error.status).toBe(404);
  });
});

describe("a one-time code", () => {
  test("a wrong code is refused and leaves the real one usable", async () => {
    const { store, service } = setup();
    await person(store, "alice");
    const minted = await service.mintSignInCode({ login: "alice", actor: ALICE });

    const wrong = await refusal(
      service.redeemSignInCode({ login: "alice", code: "AAAA-BBBB-CCCC-DDDD" }),
    );
    expect(wrong.code).toBe("invalid_code");
    expect((await service.redeemSignInCode({ login: "alice", code: minted.code })).method).toBe(
      "device",
    );
  });

  test("is recorded on mint and on redemption, with the method", async () => {
    const { store, service } = setup();
    await person(store, "alice");
    const minted = await service.mintSignInCode({
      login: "alice",
      actor: ADMIN,
      reason: "lost phone",
    });
    await service.redeemSignInCode({ login: "alice", code: minted.code });

    const records = (await store.audit.list()).filter(
      (record) => record.action === "identity.sign_in_code",
    );
    expect(records.some((record) => record.detail?.minted === true)).toBe(true);
    expect(records.some((record) => record.detail?.method === "admin")).toBe(true);
    expect(records.every((record) => record.target === "alice")).toBe(true);
  });
});
