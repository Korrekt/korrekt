/** Accounts and one-time sign-in codes (0079, 0074). */

import type { UserRecord } from "../../store/types";
import type { IdentityService } from "./types";
import type { ServiceContext } from "./context";
import { IdentityError } from "./errors";
import { codeMatches, generateCode, hashCode } from "./codes";
import { DEVICE_CODE_TTL_SECONDS, RECOVERY_CODE_TTL_SECONDS } from "./policy";
import type { RecoveryCodeRecord } from "../store";

export function accountMethods(
  ctx: ServiceContext,
): Pick<IdentityService, "createAccount" | "redeemSignInCode" | "mintSignInCode"> {
  const { store, identity, now, audit } = ctx;

  return {
    async createAccount(input, actor) {
      const login = input.login.trim().toLowerCase();
      if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(login)) {
        throw new IdentityError(
          "invalid_login",
          422,
          "a login is 1-39 characters: letters, digits and hyphens, starting and ending with a letter or digit",
        );
      }
      // The namespace is shared with groups: a login that spells a group's key would own
      // a namespace it does not administer (0075), so the name is refused here.
      if ((await store.users.get(login)) || (await store.groups.get(login))) {
        throw new IdentityError("name_taken", 409, "an account or group already holds that name");
      }
      const at = now();
      const displayName = input.displayName?.trim();
      const record: UserRecord = {
        id: login,
        version: 1,
        login,
        ...(displayName ? { displayName: displayName.slice(0, 100) } : {}),
        updatedAt: at,
      };
      await store.users.put(record, 0);
      await audit("account.create", {
        actor,
        target: login,
        detail: { method: "administrator" },
      });
      return record;
    },

    async redeemSignInCode(input) {
      const at = now();
      const recovery = await identity.latestRecoveryCode(input.login);
      if (!recovery) throw new IdentityError("invalid_code", 401, "no live code");
      if (recovery.expiresAt <= at) throw new IdentityError("expired_code", 401);
      if (!(await codeMatches(recovery.id, input.code, recovery.codeHash))) {
        await audit("identity.sign_in_code", {
          actor: { sub: input.login, login: input.login },
          target: input.login,
          detail: { result: "failed" },
        });
        throw new IdentityError("invalid_code", 401, "wrong code");
      }
      if (!(await identity.consumeRecoveryCode(recovery.id, at))) {
        throw new IdentityError("invalid_code", 401, "already used");
      }
      await audit("identity.sign_in_code", {
        actor: { sub: input.login, login: input.login },
        target: input.login,
        detail: { result: "accepted" },
      });
      return {
        login: input.login,
        method: recovery.mintedBy === input.login ? ("device" as const) : ("admin" as const),
      };
    },

    async mintSignInCode(input) {
      const user = await store.users.get(input.login);
      if (!user) throw new IdentityError("unknown_account", 404);
      const at = now();
      // The minter decides the lifetime: your other device is in your hand, an
      // administrator's code may wait in a chat thread until tomorrow.
      const method = input.actor.login === input.login ? "device" : "admin";
      const id = crypto.randomUUID();
      const code = generateCode(16, 4);
      const expiresAt =
        at + (method === "device" ? DEVICE_CODE_TTL_SECONDS : RECOVERY_CODE_TTL_SECONDS);
      const record: RecoveryCodeRecord = {
        id,
        login: input.login,
        codeHash: await hashCode(id, code),
        mintedBy: input.actor.login,
        ...(input.reason ? { reason: input.reason.slice(0, 200) } : {}),
        createdAt: at,
        expiresAt,
      };
      await identity.putRecoveryCode(record);
      await audit("identity.sign_in_code", {
        actor: input.actor,
        target: input.login,
        detail: { minted: true, method, expiresAt },
      });
      return { code, expiresAt };
    },
  };
}
