/** Passkey registration and assertion, and the passkey list (0003). */

import {
  b64url,
  buildAssertionOptions,
  buildRegistrationOptions,
  CHALLENGE_TTL_SECONDS,
  newChallenge,
  unb64url,
  userHandleFor,
  verifyAssertion,
  verifyRegistration,
  WebAuthnError,
  type AssertionResponse,
} from "../webauthn";
import { CoseKeyError } from "../cose";
import type { ChallengeRecord, PasskeyRecord } from "../store";
import type { AssertionResult, IdentityService, PasskeyView } from "./types";
import type { ServiceContext } from "./context";
import { IdentityError } from "./errors";

export function passkeyMethods(
  ctx: ServiceContext,
): Pick<
  IdentityService,
  | "listPasskeys"
  | "beginPasskeyRegistration"
  | "finishPasskeyRegistration"
  | "removePasskey"
  | "beginPasskeyAssertion"
  | "finishPasskeyAssertion"
> {
  const { identity, store, now, rpId, origin, rpName, audit, readPolicy } = ctx;

  function passkeyView(record: PasskeyRecord): PasskeyView {
    return {
      id: record.id,
      name: record.name,
      createdAt: record.createdAt,
      ...(record.lastUsedAt === undefined ? {} : { lastUsedAt: record.lastUsedAt }),
    };
  }

  async function consumeChallenge(
    id: string,
    kind: "register" | "assert",
  ): Promise<ChallengeRecord> {
    const record = await identity.consumeChallenge(id, now());
    if (!record || record.kind !== kind) {
      throw new IdentityError("challenge", 401, "unknown or already used");
    }
    return record;
  }

  async function finishAssertionGuarded(
    input: Parameters<IdentityService["finishPasskeyAssertion"]>[0],
  ): Promise<AssertionResult> {
    try {
      return await finishAssertion(input);
    } catch (error) {
      if (error instanceof WebAuthnError) {
        throw new IdentityError("passkey_refused", 401, error.reason);
      }
      if (error instanceof CoseKeyError) {
        throw new IdentityError("passkey_refused", 401, error.message);
      }
      throw error;
    }
  }

  async function finishAssertion(
    input: Parameters<IdentityService["finishPasskeyAssertion"]>[0],
  ): Promise<AssertionResult> {
    const at = now();
    const challenge = await consumeChallenge(input.challengeId, "assert");
    const rawCredentialId = unb64url(input.credential.id);
    if (!rawCredentialId) throw new IdentityError("passkey_refused", 401, "credential id");

    const stored = await identity.getPasskey(b64url(rawCredentialId));
    if (!stored) throw new IdentityError("passkey_refused", 401, "unknown credential");
    // A challenge requested for one account cannot complete another account's ceremony;
    // a discoverable (login-less) challenge carries no account and is decided by the key.
    if (challenge.login !== "" && challenge.login !== stored.login) {
      throw new IdentityError("challenge", 401, "challenge belongs to another account");
    }
    const publicKey = unb64url(stored.publicKey);
    if (!publicKey) throw new IdentityError("passkey_refused", 401, "stored key is unreadable");

    const policy = await readPolicy();
    const verified = await verifyAssertion({
      response: input.credential,
      expected: {
        challenge: challenge.challenge,
        origin,
        rpId,
        publicKey,
        counter: stored.counter,
      },
      policy: policy.passkeys,
    });

    if (verified.userHandle) {
      const expectedHandle = await userHandleFor(stored.login);
      if (b64url(expectedHandle) !== b64url(verified.userHandle)) {
        throw new IdentityError("passkey_refused", 401, "user handle");
      }
    }

    await identity.touchPasskey(stored.id, at, verified.counter);
    await audit("session.login", {
      actor: { sub: `passkey:${stored.id}`, login: stored.login },
      target: stored.login,
      detail: { method: "passkey", credential: stored.name },
    });
    return { login: stored.login, passkeyId: stored.id, name: stored.name };
  }

  return {
    async listPasskeys(login) {
      return (await identity.listPasskeys(login)).map(passkeyView);
    },

    async beginPasskeyRegistration(login, displayName) {
      const at = now();
      const policy = await readPolicy();
      const challengeId = crypto.randomUUID();
      const challenge = b64url(newChallenge());
      await identity.putChallenge({
        id: challengeId,
        login,
        kind: "register",
        challenge,
        createdAt: at,
        expiresAt: at + CHALLENGE_TTL_SECONDS,
      });
      const existing = await identity.listPasskeys(login);
      const profile = await store.users.get(login);
      const options = await buildRegistrationOptions({
        rpId,
        rpName,
        login,
        displayName: displayName ?? profile?.displayName,
        challenge,
        policy: policy.passkeys,
        exclude: existing.map((record) => ({ id: record.id })),
      });
      return { challengeId, expiresAt: at + CHALLENGE_TTL_SECONDS, options };
    },

    async finishPasskeyRegistration(login, input) {
      const at = now();
      const challengeRecord = await consumeChallenge(input.challengeId, "register");
      if (challengeRecord.login !== login) {
        throw new IdentityError("challenge", 401, "challenge belongs to another account");
      }
      const policy = await readPolicy();
      let verified;
      try {
        verified = await verifyRegistration({
          response: input.credential,
          expected: { challenge: challengeRecord.challenge, origin, rpId },
          policy: policy.passkeys,
        });
      } catch (error) {
        if (error instanceof WebAuthnError) {
          throw new IdentityError("passkey_refused", 401, error.reason);
        }
        if (error instanceof CoseKeyError) {
          throw new IdentityError("passkey_refused", 401, error.message);
        }
        throw error;
      }
      if (await identity.getPasskey(verified.credentialId)) {
        throw new IdentityError("credential_exists", 409);
      }
      const name = (input.name ?? "").trim().slice(0, 60) || "Passkey";
      const record: PasskeyRecord = {
        id: verified.credentialId,
        login,
        name,
        publicKey: b64url(verified.publicKey),
        counter: verified.counter,
        createdAt: at,
      };
      await identity.putPasskey(record);
      await audit("passkey.register", {
        actor: { sub: login, login },
        target: login,
        detail: { name, algorithm: verified.algorithm },
      });
      return passkeyView(record);
    },

    async removePasskey(login, id) {
      const removed = await identity.deletePasskey(id, login);
      if (removed) {
        await audit("passkey.delete", {
          actor: { sub: login, login },
          target: login,
          detail: { credential: id.slice(0, 32) },
        });
      }
      return removed;
    },

    async beginPasskeyAssertion(login) {
      const at = now();
      const policy = await readPolicy();
      const challengeId = crypto.randomUUID();
      const challenge = b64url(newChallenge());
      await identity.putChallenge({
        id: challengeId,
        login: login ?? "",
        kind: "assert",
        challenge,
        createdAt: at,
        expiresAt: at + CHALLENGE_TTL_SECONDS,
      });
      const allow = login
        ? (await identity.listPasskeys(login)).map((record) => ({ id: record.id }))
        : [];
      return {
        challengeId,
        expiresAt: at + CHALLENGE_TTL_SECONDS,
        options: buildAssertionOptions({
          rpId,
          challenge,
          ...(login ? { login } : {}),
          allow,
          policy: policy.passkeys,
        }),
      };
    },

    async finishPasskeyAssertion(input) {
      return finishAssertionGuarded(input);
    },
  };
}
