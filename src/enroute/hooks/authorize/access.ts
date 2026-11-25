import { encodeAuthorizeDenied, type AccessName } from "../codec";

const CHALLENGE = 'Basic realm="korrekt"';

export function unauthorised(help: string): Uint8Array {
  return encodeAuthorizeDenied({
    denial: "DENIAL_UNAUTHORIZED",
    wwwAuthenticate: CHALLENGE,
    help,
  });
}

/**
 * `acme/widgets.git` and `/acme/widgets` name the same repository here.
 *
 * `.git` is a URL convention with no meaning in the protocol, and which
 * spellings are one repository is an application's decision. We take both.
 */
export function repoKeyFromPath(repoPath: string): string {
  return repoPath.replace(/^\/+/, "").replace(/\.git$/, "");
}

/**
 * Group claims decide access: `korrekt:<owner>:write` implies read.
 *
 * An unspecified access is refused rather than guessed at, because Enroute
 * never sends it and treating it as "read" would be inventing an answer.
 */
export function mayAccess(
  groups: string[],
  repoKey: string,
  access: AccessName,
  resolved?: { writes: Set<string>; reads: Set<string>; admin: boolean },
): boolean {
  if (access === "ACCESS_UNSPECIFIED") return false;

  const owner = repoKey.split("/")[0] ?? "";

  // The store answered: a Korrekt-managed group ignores the claims entirely.
  if (resolved) {
    if (resolved.admin || resolved.writes.has(owner)) return true;
    if (access === "ACCESS_WRITE") return false;
    return resolved.reads.has(owner);
  }

  if (groups.includes(`korrekt:${owner}:write`)) return true;
  if (access === "ACCESS_WRITE") return false;

  return groups.includes(`korrekt:${owner}:read`);
}
