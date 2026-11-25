import { describe, expect, test } from "bun:test";

import { b64url } from "../../src/identity/webauthn";
import {
  NOW,
  challengeOf,
  es256Credential,
  refusal,
  register,
  registrationResponse,
  setup,
} from "./fixtures";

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
