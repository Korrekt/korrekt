import { mirrorPushRefusal } from "../../../api/v3/mirror";
import { OPAQUE_TOKEN_PREFIX, verifyAccessToken } from "../../../auth/access-token";
import { capabilityActor } from "../../../ci/capability";
import { credentialFromAuthorization } from "../../../auth/credentials";
import { runnerScopeOf } from "../../../auth/runner";
import { log } from "../../../lib/logger";
import { encodeAuthorizeDenied, encodeAuthorizeGranted, type AuthorizeCall } from "../codec";
import { mayAccess, repoKeyFromPath, unauthorised } from "./access";
import { encodeProposalGrant } from "./proposal";
import type { AuthorizeDeps } from "./types";

/**
 * The first hook with a real answer: which repository is this, and may this
 * caller touch it?
 *
 * Every path out of here is either an explicit grant or an explicit refusal.
 * There is no "allow because unsure" — Enroute fails the Git request closed,
 * and that is the behaviour we want when our own inputs are missing.
 */

const HELP =
  "korrekt needs an access token.\n" +
  "Use it as the password, and any username:\n" +
  "  git clone https://token@github.localhost/owner/repo.git\n";

const HELP_MISCONFIGURED = "korrekt has no token secret configured; nobody can authenticate.\n";

export async function decideAuthorize(
  call: AuthorizeCall,
  deps: AuthorizeDeps,
  now: number,
): Promise<Uint8Array> {
  const repoKey = repoKeyFromPath(call.repoPath);

  const authorization = call.headers.find(
    (header) => header.name.toLowerCase() === "authorization",
  )?.value;
  const token = credentialFromAuthorization(authorization);

  // An opaque token proves itself against the registry and never touches the signing
  // secret (0067); every other credential needs one, and its absence is misconfiguration.
  if (!deps.tokenSecret && !token?.startsWith(OPAQUE_TOKEN_PREFIX)) {
    log.error("no token secret configured; refusing authorize");
    return unauthorised(HELP_MISCONFIGURED);
  }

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

  const result = await verifyAccessToken(token, {
    tokenSecret: deps.tokenSecret,
    ...(deps.tokens ? { registry: deps.tokens } : {}),
    now,
    isRevoked: deps.isRevoked,
  });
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
    // A CI job's capability (0046) may clone the repository it builds and may push —
    // but only to what the repository's CI push policy allows, which `pre_receive`
    // enforces. Authorize cannot see the refs, so refusing here would make a legitimate
    // CI publish impossible and allowing everything here would make the policy the only
    // gate; granting write and letting `pre_receive` judge is the shape D46 describes.
    if (scope.capability) {
      if (scope.repo !== repoKey) {
        log.warn("capability refused for another repository", {
          repo: call.repoPath,
          scoped: scope.repo,
        });
        return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
      }
      if (call.access !== "ACCESS_READ" && call.access !== "ACCESS_WRITE") {
        return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
      }
      // A mirror (D44) is read-only for every client, and a CI job is a client: the next
      // fetch would rewind whatever it published.
      const upstream =
        call.access === "ACCESS_WRITE" ? await deps.mirrorUpstream?.(repoKey) : undefined;
      if (upstream) {
        return encodeAuthorizeDenied({
          denial: "DENIAL_FORBIDDEN",
          help: mirrorPushRefusal(upstream),
        });
      }
      return encodeAuthorizeGranted({
        repoKey,
        actor: capabilityActor(scope.capability),
      });
    }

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

  // A personal access token is a ceiling under the account (0069). Git is the largest
  // repository surface there is, so a token without `repo` may read a public repository
  // as any anonymous caller may, and nothing else: no private read and no push, whatever
  // the account's groups say. Signed machine credentials have no scope list and were
  // handled above.
  if (result.scopes !== undefined && !result.scopes.includes("repo")) {
    if (call.access === "ACCESS_READ" && (await deps.isPublic?.(repoKey))) {
      return encodeAuthorizeGranted({ repoKey, actor: "anonymous" });
    }
    return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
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
  if (mayAccess(result.claims.groups, repoKey, call.access, access)) {
    return encodeAuthorizeGranted({ repoKey, actor: result.claims.sub });
  }

  // 0049–0052. "May push" and "may contribute" were one permission; they no longer are.
  // A reader may run `receive-pack`, but the only refs it may move are its own proposal
  // branches (0055). This call never sees a refname, so the namespace is enforced where a
  // refname exists — `pre_receive` — and the grant carries the login that namespace
  // belongs to. A push that arrives without that context may not create anything.
  if (
    call.access === "ACCESS_WRITE" &&
    mayAccess(result.claims.groups, repoKey, "ACCESS_READ", access) &&
    result.claims.login !== "" &&
    (await deps.acceptsContributions?.(repoKey))
  ) {
    return encodeAuthorizeGranted({
      repoKey,
      actor: result.claims.sub,
      context: encodeProposalGrant(result.claims.login),
    });
  }

  return encodeAuthorizeDenied({ denial: "DENIAL_FORBIDDEN" });
}
