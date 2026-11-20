/**
 * The credential a fork's copy uses (D46).
 *
 * A fork is filled by asking Enroute to fetch the parent out of this deployment's own Git
 * listener, so that fetch arrives at the `authorize` hook like any other clone and needs a
 * credential that may read exactly the parent. D43's runner claim is that credential: one
 * repository, `upload-pack` only, refused on every write and on every REST route. Reusing
 * it rather than inventing a third kind of token keeps one narrow shape in the codebase —
 * a narrower claim would only be the same rule written twice.
 *
 * The token exists for one call. It is never put on the repository record, never put in an
 * audit entry and never logged: the only copy of it is the one in the fetch that is in
 * flight, and it dies with the process if that call never returns.
 */

import { mintRunnerToken } from "./runner";

/**
 * Fifteen minutes.
 *
 * Enroute authorises each request of the fetch, and a large first copy can spend minutes
 * streaming one pack, so the credential must outlive the copy it was minted for. Anything
 * longer would only extend the window a token that escaped memory stays useful.
 */
export const FORK_COPY_TOKEN_LIFETIME_SECONDS = 15 * 60;

/**
 * Branches and tags are what a clone needs. `refs/pull/` is deliberately absent: those
 * refs describe the parent's review, and a fork that carried them would advertise pull
 * requests it has no record of.
 */
export const FORK_COPY_PREFIXES = ["refs/heads/", "refs/tags/"];

export interface ForkCopyCredential {
  /** Sent as a bearer token; Enroute's `FetchFromRemote` sends it on each request. */
  token: string;
  expiresAt: number;
}

export function mintForkCopyCredential(input: {
  secret: string;
  parent: string;
  now: number;
}): ForkCopyCredential {
  const minted = mintRunnerToken({
    secret: input.secret,
    repo: input.parent,
    now: input.now,
    lifetimeSeconds: FORK_COPY_TOKEN_LIFETIME_SECONDS,
  });
  return { token: minted.token, expiresAt: minted.expiresAt };
}

/**
 * Where the parent answers inside the deployment's own network: `<gitUrl>/<key>.git`.
 *
 * The trailing slash is trimmed rather than required, because an operator writing
 * `KORREKT_GIT_URL` in a compose file has no reason to know which form we accept.
 */
export function forkCopyUrl(gitUrl: string, parent: string): string {
  return `${gitUrl.replace(/\/+$/, "")}/${parent}.git`;
}
