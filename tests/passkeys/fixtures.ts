import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonlStore } from "../../src/store/store";
import type { Store } from "../../src/store/types";
import { createIdentityService, IdentityError, type PasskeyView } from "../../src/identity/service";
import { createMemoryIdentityStore } from "../../src/identity/store";
import { encodeCbor, type CborValue } from "../../src/identity/cbor";
import {
  authenticatorData,
  b64url,
  sha256,
  unb64url,
  userHandleFor,
  type AssertionResponse,
  type RegistrationResponse,
} from "../../src/identity/webauthn";

export const NOW = 1_700_000_000;
export const ORIGIN = "https://forge.example";
export const RP_ID = "forge.example";

export const dirs: string[] = [];
export const stores: Store[] = [];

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

export function setup(): {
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
  });
  return { store, service, clock };
}

export async function person(store: Store, login: string, email?: string): Promise<void> {
  await store.users.put(
    { id: login, version: 1, login, ...(email ? { email } : {}), updatedAt: NOW },
    0,
  );
}

export interface Fixture {
  credentialId: Uint8Array;
  keyPair: CryptoKeyPair;
  cose: Uint8Array;
}

export async function es256Credential(credentialId?: Uint8Array): Promise<Fixture> {
  const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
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

export function challengeOf(options: Record<string, unknown>): string {
  return (options.publicKey as { challenge: string }).challenge;
}

export async function registrationResponse(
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
      ...(options.backupEligible === undefined ? {} : { backupEligible: options.backupEligible }),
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

export async function assertionResponse(input: {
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

export async function refusal(promise: Promise<unknown>): Promise<IdentityError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IdentityError) return error;
    throw error;
  }
  throw new Error("expected the ceremony to be refused");
}

export async function register(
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
