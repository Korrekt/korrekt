import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerIdentityRoutes } from "../src/api/v3/identity";
import type { ApiDeps, ApiEnv } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { RepositoryRegistry } from "../src/enroute/api/registry";
import { attachIdentity } from "../src/identity/registry";
import { createJsonlStore } from "../src/store/store";
import type { Store } from "../src/store/types";
import {
  createIdentityService,
  IdentityError,
  type PasskeyView,
} from "../src/identity/service";
import { createMemoryIdentityStore, createSqlIdentityStore } from "../src/identity/store";
import { loadMigrations, splitSql } from "../src/store/migrate";
import { sqliteDriver } from "../src/store/sql";
import { encodeCbor, type CborValue } from "../src/identity/cbor";
import {
  authenticatorData,
  b64url,
  sha256,
  unb64url,
  userHandleFor,
  type AssertionResponse,
  type RegistrationResponse,
} from "../src/identity/webauthn";

const NOW = 1_700_000_000;
const ORIGIN = "https://forge.example";
const RP_ID = "forge.example";

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      await store.close();
    } catch {
      // The writer lock is released in `close`; a failure here is not the test's subject.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(): {
  store: Store;
  service: ReturnType<typeof createIdentityService>;
  clock: { now: number };
} {
  const dataDir = mkdtempSync(join(tmpdir(), "korrekt-passkeys-"));
  dirs.push(dataDir);
  const store = createJsonlStore({ dataDir, lock: false });
  stores.push(store);
  const clock = { now: NOW };
  const service = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now: () => clock.now,
    publicUrl: ORIGIN,
    deliver: () => {},
  });
  return { store, service, clock };
}

async function person(store: Store, login: string, email?: string): Promise<void> {
  await store.users.put(
    { id: login, version: 1, login, ...(email ? { email } : {}), updatedAt: NOW },
    0,
  );
}

interface Fixture {
  credentialId: Uint8Array;
  keyPair: CryptoKeyPair;
  cose: Uint8Array;
}

async function es256Credential(credentialId?: Uint8Array): Promise<Fixture> {
  const keyPair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
  const x = unb64url(jwk.x ?? "");
  const y = unb64url(jwk.y ?? "");
  if (!x || !y) throw new Error("test key has no coordinates");
  const cose = encodeCbor(
    new Map<CborValue, CborValue>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, x],
      [-3, y],
    ]),
  );
  return {
    credentialId: credentialId ?? crypto.getRandomValues(new Uint8Array(16)),
    keyPair,
    cose,
  };
}

function challengeOf(options: Record<string, unknown>): string {
  return (options.publicKey as { challenge: string }).challenge;
}

async function registrationResponse(
  fixture: Fixture,
  challenge: string,
  options: {
    type?: string;
    origin?: string;
    userPresent?: boolean;
    userVerified?: boolean;
    backupEligible?: boolean;
    attachment?: string;
    counter?: number;
  } = {},
): Promise<RegistrationResponse> {
  const authData = authenticatorData({
    rpIdHash: await sha256(new TextEncoder().encode(RP_ID)),
    counter: options.counter ?? 0,
    flags: {
      userPresent: options.userPresent ?? true,
      userVerified: options.userVerified ?? true,
      ...(options.backupEligible === undefined
        ? {}
        : { backupEligible: options.backupEligible }),
    },
    attested: { credentialId: fixture.credentialId, publicKey: fixture.cose },
  });
  const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({
      type: options.type ?? "webauthn.create",
      challenge,
      origin: options.origin ?? ORIGIN,
      crossOrigin: false,
    }),
  );
  const attestationObject = encodeCbor(
    new Map<CborValue, CborValue>([
      ["fmt", "none"],
      ["attStmt", new Map<CborValue, CborValue>()],
      ["authData", authData],
    ]),
  );
  const id = b64url(fixture.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    ...(options.attachment ? { authenticatorAttachment: options.attachment } : {}),
    response: {
      clientDataJSON: b64url(clientDataJSON),
      attestationObject: b64url(attestationObject),
      transports: ["internal"],
    },
  };
}

async function assertionResponse(input: {
  fixture: Fixture;
  challenge: string;
  login: string;
  counter?: number;
  userVerified?: boolean;
  userPresent?: boolean;
  wrongSignature?: boolean;
  includeHandle?: boolean;
}): Promise<AssertionResponse> {
  const authData = authenticatorData({
    rpIdHash: await sha256(new TextEncoder().encode(RP_ID)),
    counter: input.counter ?? 1,
    flags: {
      userPresent: input.userPresent ?? true,
      userVerified: input.userVerified ?? true,
    },
  });
  const clientDataJSON = new TextEncoder().encode(
    JSON.stringify({ type: "webauthn.get", challenge: input.challenge, origin: ORIGIN }),
  );
  const clientHash = await sha256(clientDataJSON);
  const signed = new Uint8Array(authData.length + clientHash.length);
  signed.set(authData, 0);
  signed.set(clientHash, authData.length);
  if (input.wrongSignature) signed[signed.length - 1] = (signed[signed.length - 1] ?? 0) ^ 0xff;
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      input.fixture.keyPair.privateKey,
      signed,
    ),
  );
  const id = b64url(input.fixture.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    response: {
      clientDataJSON: b64url(clientDataJSON),
      authenticatorData: b64url(authData),
      signature: b64url(signature),
      ...(input.includeHandle === false
        ? {}
        : { userHandle: b64url(await userHandleFor(input.login)) }),
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<IdentityError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IdentityError) return error;
    throw error;
  }
  throw new Error("expected the ceremony to be refused");
}

async function register(
  service: ReturnType<typeof createIdentityService>,
  login: string,
  fixture: Fixture,
  name = "Laptop",
  options: Parameters<typeof registrationResponse>[2] = {},
): Promise<PasskeyView> {
  const begin = await service.beginPasskeyRegistration(login);
  const response = await registrationResponse(fixture, challengeOf(begin.options), options);
  return service.finishPasskeyRegistration(login, {
    name,
    challengeId: begin.challengeId,
    credential: response,
  });
}

describe("passkeys: registration", () => {
  test("registers a credential, names it, and lists it with creation time", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    const view = await register(service, "alice", fixture, "Work laptop");

    expect(view.id).toBe(b64url(fixture.credentialId));
    expect(view.name).toBe("Work laptop");
    expect(view.createdAt).toBe(NOW);
    expect(view.lastUsedAt).toBeUndefined();

    const listed = await service.listPasskeys("alice");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("Work laptop");
  });

  test("keeps several named credentials per account", async () => {
    const { service } = setup();
    const first = await es256Credential();
    const second = await es256Credential();
    await register(service, "alice", first, "Laptop");
    await register(service, "alice", second, "Phone");

    const listed = await service.listPasskeys("alice");
    expect(listed.map((entry) => entry.name).sort()).toEqual(["Laptop", "Phone"]);
    expect(listed.map((entry) => entry.id)).toContain(b64url(second.credentialId));
  });

  test("refuses a credential id that is already registered", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    await register(service, "alice", fixture);

    const begin = await service.beginPasskeyRegistration("bob");
    const response = await registrationResponse(fixture, challengeOf(begin.options));
    const error = await refusal(
      service.finishPasskeyRegistration("bob", {
        name: "Copy",
        challengeId: begin.challengeId,
        credential: response,
      }),
    );
    expect(error.code).toBe("credential_exists");
    expect(error.status).toBe(409);
  });

  test("a challenge is single use", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    const begin = await service.beginPasskeyRegistration("alice");
    const response = await registrationResponse(fixture, challengeOf(begin.options));
    await service.finishPasskeyRegistration("alice", {
      challengeId: begin.challengeId,
      credential: response,
    });

    const error = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: begin.challengeId,
        credential: response,
      }),
    );
    expect(error.code).toBe("challenge");
  });

  test("an expired challenge cannot register anything", async () => {
    const { service, clock } = setup();
    const fixture = await es256Credential();
    const begin = await service.beginPasskeyRegistration("alice");
    const response = await registrationResponse(fixture, challengeOf(begin.options));
    clock.now += 301;

    const error = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: begin.challengeId,
        credential: response,
      }),
    );
    expect(error.code).toBe("challenge");
    expect(await service.listPasskeys("alice")).toHaveLength(0);
  });

  test("another account's challenge cannot be used", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    const begin = await service.beginPasskeyRegistration("alice");
    const response = await registrationResponse(fixture, challengeOf(begin.options));
    const error = await refusal(
      service.finishPasskeyRegistration("bob", {
        challengeId: begin.challengeId,
        credential: response,
      }),
    );
    expect(error.code).toBe("challenge");
  });

  test("the ceremony type and origin are checked", async () => {
    const { service } = setup();
    const fixture = await es256Credential();

    const wrongType = await service.beginPasskeyRegistration("alice");
    const typeError = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: wrongType.challengeId,
        credential: await registrationResponse(fixture, challengeOf(wrongType.options), {
          type: "webauthn.get",
        }),
      }),
    );
    expect(typeError.detail).toBe("ceremony_type");

    const wrongOrigin = await service.beginPasskeyRegistration("alice");
    const originError = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: wrongOrigin.challengeId,
        credential: await registrationResponse(fixture, challengeOf(wrongOrigin.options), {
          origin: "https://evil.example",
        }),
      }),
    );
    expect(originError.detail).toBe("origin");
  });

  test("user presence and the configured user verification are required", async () => {
    const { service } = setup();
    const fixture = await es256Credential();

    const absent = await service.beginPasskeyRegistration("alice");
    const presenceError = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: absent.challengeId,
        credential: await registrationResponse(fixture, challengeOf(absent.options), {
          userPresent: false,
        }),
      }),
    );
    expect(presenceError.detail).toBe("user_presence");

    const unverified = await service.beginPasskeyRegistration("alice");
    const verificationError = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: unverified.challengeId,
        credential: await registrationResponse(fixture, challengeOf(unverified.options), {
          userVerified: false,
        }),
      }),
    );
    expect(verificationError.detail).toBe("user_verification");
  });

  test("'preferred' accepts a credential without user verification", async () => {
    const { service } = setup();
    await service.updatePolicy({ passkeys: { userVerification: "preferred" } });
    const fixture = await es256Credential();
    const view = await register(service, "alice", fixture, "Laptop", { userVerified: false });
    expect(view.name).toBe("Laptop");
  });

  test("the synced-passkey policy refuses backup-eligible credentials", async () => {
    const { service } = setup();
    await service.updatePolicy({ passkeys: { allowSyncedPasskeys: false } });
    const fixture = await es256Credential();
    const begin = await service.beginPasskeyRegistration("alice");
    const error = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: begin.challengeId,
        credential: await registrationResponse(fixture, challengeOf(begin.options), {
          backupEligible: true,
        }),
      }),
    );
    expect(error.detail).toBe("synced_passkey_refused");
  });

  test("the authenticator-attachment policy is enforced when the client reports one", async () => {
    const { service } = setup();
    await service.updatePolicy({ passkeys: { authenticatorAttachment: "platform" } });
    const fixture = await es256Credential();
    const begin = await service.beginPasskeyRegistration("alice");
    const error = await refusal(
      service.finishPasskeyRegistration("alice", {
        challengeId: begin.challengeId,
        credential: await registrationResponse(fixture, challengeOf(begin.options), {
          attachment: "cross-platform",
        }),
      }),
    );
    expect(error.detail).toBe("authenticator_attachment");
  });
});

describe("passkeys: assertion", () => {
  test("asserts a registered credential, stamps last use, and reports the account", async () => {
    const { service, store, clock } = setup();
    await person(store, "alice");
    const fixture = await es256Credential();
    await register(service, "alice", fixture);

    const begin = await service.beginPasskeyAssertion("alice");
    clock.now += 10;
    const result = await service.finishPasskeyAssertion({
      challengeId: begin.challengeId,
      credential: await assertionResponse({
        fixture,
        challenge: challengeOf(begin.options),
        login: "alice",
        counter: 4,
      }),
    });

    expect(result.login).toBe("alice");
    expect(result.name).toBe("Laptop");
    const [stored] = await service.listPasskeys("alice");
    expect(stored?.lastUsedAt).toBe(clock.now);
  });

  test("multiple credentials for one account are all offered and each works", async () => {
    const { service } = setup();
    const first = await es256Credential();
    const second = await es256Credential();
    await register(service, "alice", first, "Laptop");
    await register(service, "alice", second, "Phone");

    const begin = await service.beginPasskeyAssertion("alice");
    const allowed = (begin.options.publicKey as { allowCredentials: Array<{ id: string }> })
      .allowCredentials;
    expect(allowed.map((entry) => entry.id).sort()).toEqual(
      [b64url(first.credentialId), b64url(second.credentialId)].sort(),
    );

    const result = await service.finishPasskeyAssertion({
      challengeId: begin.challengeId,
      credential: await assertionResponse({
        fixture: second,
        challenge: challengeOf(begin.options),
        login: "alice",
      }),
    });
    expect(result.passkeyId).toBe(b64url(second.credentialId));
  });

  test("a wrong signature is refused", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    await register(service, "alice", fixture);
    const begin = await service.beginPasskeyAssertion("alice");
    const error = await refusal(
      service.finishPasskeyAssertion({
        challengeId: begin.challengeId,
        credential: await assertionResponse({
          fixture,
          challenge: challengeOf(begin.options),
          login: "alice",
          wrongSignature: true,
        }),
      }),
    );
    expect(error.code).toBe("passkey_refused");
    expect(error.detail).toBe("signature");
  });

  test("user verification is checked during assertion too", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    await register(service, "alice", fixture);
    const begin = await service.beginPasskeyAssertion("alice");
    const error = await refusal(
      service.finishPasskeyAssertion({
        challengeId: begin.challengeId,
        credential: await assertionResponse({
          fixture,
          challenge: challengeOf(begin.options),
          login: "alice",
          userVerified: false,
        }),
      }),
    );
    expect(error.detail).toBe("user_verification");
  });

  test("a challenge issued for another account cannot assert", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    await register(service, "alice", fixture);
    const begin = await service.beginPasskeyAssertion("bob");
    const error = await refusal(
      service.finishPasskeyAssertion({
        challengeId: begin.challengeId,
        credential: await assertionResponse({
          fixture,
          challenge: challengeOf(begin.options),
          login: "alice",
        }),
      }),
    );
    expect(error.detail).toBe("challenge belongs to another account");
  });

  test("a counter that does not advance is a clone signal", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    await register(service, "alice", fixture);

    const first = await service.beginPasskeyAssertion("alice");
    await service.finishPasskeyAssertion({
      challengeId: first.challengeId,
      credential: await assertionResponse({
        fixture,
        challenge: challengeOf(first.options),
        login: "alice",
        counter: 7,
      }),
    });

    const replay = await service.beginPasskeyAssertion("alice");
    const error = await refusal(
      service.finishPasskeyAssertion({
        challengeId: replay.challengeId,
        credential: await assertionResponse({
          fixture,
          challenge: challengeOf(replay.options),
          login: "alice",
          counter: 7,
        }),
      }),
    );
    expect(error.detail).toBe("counter");
  });

  test("an unknown credential gets the same refusal as a bad signature", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    const begin = await service.beginPasskeyAssertion();
    const error = await refusal(
      service.finishPasskeyAssertion({
        challengeId: begin.challengeId,
        credential: await assertionResponse({
          fixture,
          challenge: challengeOf(begin.options),
          login: "alice",
        }),
      }),
    );
    expect(error.code).toBe("passkey_refused");
    expect(error.detail).toBe("unknown credential");
  });

  test("an expired assertion challenge is refused", async () => {
    const { service, clock } = setup();
    const fixture = await es256Credential();
    await register(service, "alice", fixture);
    const begin = await service.beginPasskeyAssertion("alice");
    clock.now += 301;
    const error = await refusal(
      service.finishPasskeyAssertion({
        challengeId: begin.challengeId,
        credential: await assertionResponse({
          fixture,
          challenge: challengeOf(begin.options),
          login: "alice",
        }),
      }),
    );
    expect(error.code).toBe("challenge");
  });
});

describe("passkeys: routes", () => {
  test("the authenticated route returns browser-ready creation options", async () => {
    const { store, service, clock } = setup();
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
    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      c.set("claims", {
        sub: "local:alice",
        login: "alice",
        groups: [],
        iat: clock.now,
        exp: clock.now + 3600,
      });
      await next();
    });
    registerIdentityRoutes(api, deps);

    const response = await api.request("/user/passkeys/options", { method: "POST" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      challengeId: string;
      options: { publicKey: { rp: { id: string }; pubKeyCredParams: Array<{ alg: number }> } };
    };
    expect(body.challengeId).toBeTruthy();
    expect(body.options.publicKey.rp.id).toBe(RP_ID);
    expect(body.options.publicKey.pubKeyCredParams.map((entry) => entry.alg)).toEqual([
      -7, -257, -8,
    ]);

    const listed = await api.request("/user/passkeys");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ passkeys: [] });
  });
});

describe("passkeys: the SQL store", () => {
  test("a credential registered through SQL is listed and asserts", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-passkeys-sql-"));
    dirs.push(dataDir);
    const store = createJsonlStore({ dataDir, lock: false });
    stores.push(store);

    const migration = loadMigrations().find((entry) => entry.version === 5);
    expect(migration?.name).toBe("0005-identity.sql");
    const driver = sqliteDriver(":memory:");
    await driver.batch(
      (migration?.statements ?? []).map((statement) => ({ sql: statement })),
    );

    const clock = { now: NOW };
    const service = createIdentityService({
      store,
      identity: createSqlIdentityStore(driver),
      now: () => clock.now,
      publicUrl: ORIGIN,
      deliver: () => {},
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

describe("passkeys: removal", () => {
  test("only the owning account may remove a credential", async () => {
    const { service } = setup();
    const fixture = await es256Credential();
    const view = await register(service, "alice", fixture);
    expect(await service.removePasskey("bob", view.id)).toBe(false);
    expect(await service.removePasskey("alice", view.id)).toBe(true);
    expect(await service.listPasskeys("alice")).toHaveLength(0);
  });
});
