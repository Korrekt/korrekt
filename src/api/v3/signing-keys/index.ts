/**
 * Signing keys, and what a commit's signature is worth (0086).
 *
 * A person registers the keys they sign with — an OpenPGP armored block or an SSH key line —
 * and a commit is verified against the keys of every account that could have made it. The
 * verdict names the key, and the key names the login, so "verified" is a statement about a
 * person and a key that a reader can check rather than a badge that appears from nowhere.
 */

import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerPublicSigningKeyRoutes } from "./public-keys";
import { registerUserSigningKeyRoutes } from "./user-keys";

export { loadSigningKeys, verificationJson, verifyCommit } from "./shared";
export type { ParsedKey } from "./shared";

export function registerSigningKeyRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerUserSigningKeyRoutes(api, deps);
  registerPublicSigningKeyRoutes(api, deps);
}
