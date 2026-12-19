// Access answers live in one module (D36); these are the shapes the routes already use.
import {
  canAdminister as canAdministerAccess,
  canRead as canReadAccess,
  canWrite as canWriteAccess,
  isAdmin as isAdminAccess,
  type Access,
} from "../../../policy/access";

export {
  canAdminister as canAdministerAccess,
  canRead as canReadAccess,
  canWrite as canWriteAccess,
} from "../../../policy/access";
export type { Access } from "../../../policy/access";

import type { TokenClaims } from "../../../enroute/hooks/token";
import type { Actor } from "../../../store/types";

import { type ApiContext } from "./deps";

export function ownerOf(key: string): string {
  return key.split("/")[0] ?? "";
}

export function nameOf(key: string): string {
  return key.split("/")[1] ?? key;
}

export function branchName(defaultBranch: string): string {
  return defaultBranch.replace(/^refs\/heads\//, "") || "main";
}

export const canWrite = canWriteAccess;

export const canRead = canReadAccess;

export const canAdminister = canAdministerAccess;

export const isAdmin = isAdminAccess;

/**
 * The caller's resolved access. The authentication middleware computes it once per
 * request from the claims and the store, because a Korrekt-managed group's roster can
 * change while a token is still valid.
 *
 * A route reached without it is a routing fault, not a claims-only caller: resolving
 * from claims alone would skip every Korrekt-managed roster and drop team and
 * collaborator grants (D36), so the answer would be wrong in both directions. Refuse
 * instead, and the 500 says the middleware was skipped.
 */
export async function accessOf(c: ApiContext): Promise<Access> {
  const resolved = c.get("access");
  if (resolved) return await resolved;
  throw new Error("access was not resolved for this request");
}

export function actorFromClaims(claims: TokenClaims, publicUrl: string): Actor {
  const host = new URL(publicUrl).hostname;
  return {
    sub: claims.sub,
    login: claims.login,
    ...(claims.name ? { name: claims.name } : {}),
    email: claims.email ?? `${claims.login}@users.noreply.${host}`,
  };
}
