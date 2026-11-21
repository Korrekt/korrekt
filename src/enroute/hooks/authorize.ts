import { mirrorPushRefusal } from "../../api/v3/mirror";
import {
  encodeAuthorizeDenied,
  encodeAuthorizeGranted,
  type AccessName,
  type AuthorizeCall,
} from "./codec";
import { credentialFromAuthorization } from "../../auth/credentials";
import { runnerScopeOf } from "../../auth/runner";
import { verifyToken } from "./token";
import { log } from "../../lib/logger";

/**
 * The first hook with a real answer: which repository is this, and may this
 * caller touch it?
 *
 * Every path out of here is either an explicit grant or an explicit refusal.
 * There is no "allow because unsure" — Enroute fails the Git request closed,
 * and that is the behaviour we want when our own inputs are missing.
 */

const CHALLENGE = 'Basic realm="korrekt"';

const HELP =
  "korrekt needs an access token.\n" +
  "Use it as the password, and any username:\n" +
  "  git clone https://token@github.localhost/owner/repo.git\n";

const HELP_MISCONFIGURED =
  "korrekt has no token secret configured; nobody can authenticate.\n";

export interface AuthorizeDeps {
  /** HMAC secret for access tokens. Without it, every request is refused. */
  tokenSecret: string | undefined;
  /**
   * Whether this repository exists.
   *
   * D10 says a push may not create a repository, so this is the answer the
   * registry cache provides. A cache that has never loaded must not answer;
   * `registryReady` is how the route knows to fail closed instead.
   */
  repoExists?: (repoKey: string) => boolean;
  /** False until the registry has loaded at least once. */
  registryReady?: () => boolean;
  /** Revoked `jti`s (D24). */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Whether the repository is public, which makes reads anonymous (D31). */
  isPublic?: (repoKey: string) => boolean | Promise<boolean>;
  /**
   * The upstream a repository mirrors, when it mirrors one (D44).
   *
   * A mirrored repository is read-only for clients: the upstream is the source of truth,
   * and the next fetch would rewind a branch a push had moved. Answering here rather than
   * letting the push land is the difference between a refusal and a silently deleted
   * commit.
   */
  mirrorUpstream?: (repoKey: string) => string | undefined | Promise<string | undefined>;
  /**
   * Resolves a token's claims into group roles (D36). Without it this falls back to the
   * claims alone, which is what a hook-only test wants and what a Korrekt-managed group
   * must not rely on: its roster lives in the store.
   */
  accessFor?: (claims: { login: string; groups: string[] }) =>
    | { writes: Set<string>; reads: Set<string>; admin: boolean }
    | undefined
    | Promise<{ writes: Set<string>; reads: Set<string>; admin: boolean } | undefined>;
}

export async function decideAuthorize(
  call: AuthorizeCall,
  deps: AuthorizeDeps,
  now: number,
): Promise<Uint8Array> {
  const repoKey = repoKeyFromPath(call.repoPath);

  const secret = deps.tokenSecret;
  if (!secret) {
    log.error("no token secret configured; refusing authorize");
    return unauthorised(HELP_MISCONFIGURED);
  }

  const authorization = call.headers.find(
    (header) => header.name.toLowerCase() === "authorization",
  )?.value;
  const token = credentialFromAuthorization(authorization);

  if (!token) {
    // A public repository is world-readable (D31), so a clone needs no credential.
    // A private one is challenged rather than answered 404: `git` only prompts
    // when it sees `WWW-Authenticate`, and a 404 would leave the person stuck.
    // Either way, writes are never granted without a token.
    if (deps.repoExists && !deps.repoExists(repoKey)) {
      return encodeAuthorizeDenied({ denial: "DENIAL_NOT_FOUND" });
    }
    if (call.access === "ACCESS_READ" && (await deps.isPublic?.(repoKey))) {
      return encodeAuthorizeGranted({ repoKey, actor: "anonymous" });
    }
    return unauthorised(HELP);
  }

  const result = await verifyToken(token, secret, now, { isRevoked: deps.isRevoked });
  if (!result.ok) {
    // Logged, never returned: which check failed is not the caller's business.
    log.warn("authorize token rejected", { reason: result.reason, repo: call.repoPath });
    return unauthorised(HELP);
  }

  // Only asked when the registry exists. Answering NOT_FOUND ahead of
  // UNAUTHORIZED is also a disclosure choice, and we always authenticate first.
  if (deps.repoExists && !deps.repoExists(repoKey)) {
    return encodeAuthorizeDenied({ denial: "DENIAL_NOT_FOUND" });
  }

  const scope = runnerScopeOf(result.claims);

  // `verifyToken` refuses a claim it cannot read, so this is belt and braces: a caller
  // that ever skips verification must not see a broken claim as a person.
  if (scope.kind === "invalid") {
    log.warn("authorize token carries an unreadable runner claim", { repo: call.repoPath });
    return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
  }

  if (scope.kind === "runner") {
    // D43: `ACCESS_READ` is `upload-pack` and `ACCESS_WRITE` is `receive-pack`, so "may
    // read its own repository and nothing else" is exactly this test. Refusing every
    // write here is what stops a build machine rewriting the source it is testing —
    // groups never enter into it, because a worker is not a person.
    if (call.access !== "ACCESS_READ" || scope.repo !== repoKey) {
      log.warn("runner credential refused", {
        repo: call.repoPath,
        access: call.access,
        scoped: scope.repo,
      });
      return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
    }
    return encodeAuthorizeGranted({ repoKey, actor: result.claims.sub });
  }

  const upstream =
    call.access === "ACCESS_WRITE" ? await deps.mirrorUpstream?.(repoKey) : undefined;
  if (upstream) {
    // The copy lives with the mirror, so the hook and the API cannot explain the same
    // refusal two different ways (D44).
    return encodeAuthorizeDenied({
      denial: "DENIAL_FORBIDDEN",
      help: mirrorPushRefusal(upstream),
    });
  }

  const access = await deps.accessFor?.(result.claims);
  if (!mayAccess(result.claims.groups, repoKey, call.access, access)) {
    return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
  }

  return encodeAuthorizeGranted({ repoKey, actor: result.claims.sub });
}

function unauthorised(help: string): Uint8Array {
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
function repoKeyFromPath(repoPath: string): string {
  return repoPath.replace(/^\/+/, "").replace(/\.git$/, "");
}

/**
 * Group claims decide access: `korrekt:<owner>:write` implies read.
 *
 * An unspecified access is refused rather than guessed at, because Enroute
 * never sends it and treating it as "read" would be inventing an answer.
 */
function mayAccess(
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
