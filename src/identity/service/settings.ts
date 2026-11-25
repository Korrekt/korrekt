/** The settings methods: the policy and the session window an administrator sees. */

import type { IdentityService } from "./types";
import type { ServiceContext } from "./context";
import { validatePolicyPatch } from "./validation";
import { mergePolicy } from "./policy";
import { IdentityError } from "./errors";

export function settingsMethods(
  ctx: ServiceContext,
): Pick<IdentityService, "policy" | "updatePolicy" | "sessionLifetime"> {
  const { identity, now, audit, readPolicy } = ctx;

  return {
    async policy() {
      return readPolicy();
    },

    async updatePolicy(patch, actor) {
      validatePolicyPatch(patch);
      const current = await readPolicy();
      const merged = mergePolicy({
        passkeys: { ...current.passkeys, ...(patch.passkeys as object | undefined) },
        sessions: { ...current.sessions, ...(patch.sessions as object | undefined) },
      });
      if (merged.sessions.absoluteSeconds < merged.sessions.idleSeconds) {
        throw new IdentityError("invalid_policy", 422, "absolute lifetime shorter than idle");
      }
      await identity.setSetting("policy", JSON.stringify(merged), now());
      await audit("identity.settings", {
        actor: actor ?? null,
        target: "identity",
        detail: {
          idleSeconds: merged.sessions.idleSeconds,
          absoluteSeconds: merged.sessions.absoluteSeconds,
          userVerification: merged.passkeys.userVerification,
        },
      });
      // The session window decides how long a stolen cookie lives, so it gets its own
      // record even when the same request also changed a passkey setting.
      if (
        patch.sessions &&
        typeof patch.sessions === "object" &&
        Object.keys(patch.sessions).length > 0
      ) {
        await audit("session.settings", {
          actor: actor ?? null,
          target: "identity",
          detail: {
            idleSeconds: merged.sessions.idleSeconds,
            absoluteSeconds: merged.sessions.absoluteSeconds,
          },
        });
      }
      return merged;
    },

    async sessionLifetime() {
      const policy = await readPolicy();
      return {
        idleSeconds: policy.sessions.idleSeconds,
        absoluteSeconds: policy.sessions.absoluteSeconds,
      };
    },
  };
}
