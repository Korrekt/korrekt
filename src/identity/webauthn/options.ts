/** The option objects a browser's `create()` and `get()` are given. */

import { ALGORITHMS, b64url, TIMEOUT_MS, userHandleFor } from "./bytes";
import type { PasskeyPolicy } from "./types";

export async function buildRegistrationOptions(input: {
  rpId: string;
  rpName: string;
  login: string;
  displayName?: string;
  challenge: string;
  policy: PasskeyPolicy;
  exclude: Array<{ id: string; transports?: string[] }>;
}): Promise<Record<string, unknown>> {
  const userHandle = await userHandleFor(input.login);
  return {
    publicKey: {
      challenge: input.challenge,
      rp: { id: input.rpId, name: input.rpName },
      user: {
        id: b64url(userHandle),
        name: input.login,
        displayName: input.displayName ?? input.login,
      },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: "public-key", alg })),
      timeout: TIMEOUT_MS,
      attestation: "none",
      authenticatorSelection: {
        userVerification: input.policy.userVerification,
        residentKey: "preferred",
        requireResidentKey: false,
        ...(input.policy.authenticatorAttachment !== "any"
          ? { authenticatorAttachment: input.policy.authenticatorAttachment }
          : {}),
      },
      excludeCredentials: input.exclude.map((credential) => ({
        type: "public-key",
        id: credential.id,
        ...(credential.transports && credential.transports.length > 0
          ? { transports: credential.transports }
          : {}),
      })),
    },
  };
}

/** What `navigator.credentials.get()` should be given. */
export function buildAssertionOptions(input: {
  rpId: string;
  challenge: string;
  login?: string;
  allow: Array<{ id: string; transports?: string[] }>;
  policy: PasskeyPolicy;
}): Record<string, unknown> {
  return {
    publicKey: {
      challenge: input.challenge,
      rpId: input.rpId,
      timeout: TIMEOUT_MS,
      userVerification: input.policy.userVerification,
      allowCredentials: input.allow.map((credential) => ({
        type: "public-key",
        id: credential.id,
        ...(credential.transports && credential.transports.length > 0
          ? { transports: credential.transports }
          : {}),
      })),
    },
  };
}
