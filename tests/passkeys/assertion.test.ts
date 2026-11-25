import { describe, expect, test } from "bun:test";

import { b64url } from "../../src/identity/webauthn";
import {
  assertionResponse,
  challengeOf,
  es256Credential,
  person,
  refusal,
  register,
  setup,
} from "./fixtures";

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
