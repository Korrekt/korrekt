import { mirrorPushRefusal } from "../../api/v3/mirror";
import { OPAQUE_TOKEN_PREFIX, verifyAccessToken } from "../../auth/access-token";
import { capabilityActor } from "../../ci/capability";
import {
  encodeAuthorizeDenied,
  encodeAuthorizeGranted,
  type AccessName,
  type AuthorizeCall,
  type RefCommand,
} from "./codec";
import { credentialFromAuthorization } from "../../auth/credentials";
import { runnerScopeOf } from "../../auth/runner";
import { PROPOSAL_QUOTA } from "../../policy/proposals";
import type { TokenRegistry } from "../../store/types";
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

const HELP_MISCONFIGURED = "korrekt has no token secret configured; nobody can authenticate.\n";

export interface AuthorizeDeps {
  /** HMAC secret for signed machine credentials. Without it, every signed one is refused. */
  tokenSecret: string | undefined;
  /**
   * Personal access tokens (0067). Absent means only signed machine credentials can push;
   * an opaque token is then refused rather than guessed at.
   */
  tokens?: TokenRegistry;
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
  accessFor?: (claims: {
    login: string;
    groups: string[];
  }) =>
    | { writes: Set<string>; reads: Set<string>; admin: boolean }
    | undefined
    | Promise<{ writes: Set<string>; reads: Set<string>; admin: boolean } | undefined>;
  /**
   * Whether the repository accepts proposal branches from accounts that can read but not
   * write (0051).
   *
   * Absent means no. It is the one input that turns "can read" into "may push", and a
   * deployment that has not answered the question has not enabled outside contributions —
   * the same direction every other missing input here fails in.
   */
  acceptsContributions?: (repoKey: string) => boolean | Promise<boolean>;
}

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

/** Where proposal branches live (0050). */
export const PROPOSAL_NAMESPACE = "refs/heads/pr/";

/** The prefix one account may push into, and nobody else may. */
export function proposalNamespaceFor(login: string): string {
  return `${PROPOSAL_NAMESPACE}${login}/`;
}

/**
 * The login a contributor grant was issued for, or undefined.
 *
 * Enroute hands `Granted.context` back byte for byte on the hooks of the request it
 * admitted, so this is the one way a `pre_receive` call can learn which account
 * `authorize` let in: the actor in the hook is a subject id, and an id is not a branch
 * name. It is a claim of ours, not of the client — a client cannot set it.
 */
export function encodeProposalGrant(login: string): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ korrekt: "proposal", v: 1, login }));
}

export function readProposalGrant(context: Uint8Array): string | undefined {
  if (context.length === 0) return undefined;

  try {
    const value = JSON.parse(new TextDecoder().decode(context)) as {
      korrekt?: unknown;
      v?: unknown;
      login?: unknown;
    };
    if (value.korrekt !== "proposal" || value.v !== 1) return undefined;
    if (typeof value.login !== "string" || value.login === "") return undefined;
    return value.login;
  } catch {
    // Not our context. Another grant, or a deployment that puts something else there:
    // either way there is no namespace to allow, and the caller is judged as a plain
    // writer rather than credited with a proposal of unknown ownership.
    return undefined;
  }
}

/**
 * Whether one command of a contributor's push may land.
 *
 * Only the namespace is in question — the push reaches here because `authorize` granted
 * it, and `pre_receive` is where the refname finally exists. Creates also count against
 * the quota (0053): a push that tries to make eleven branches is refused on the eleventh,
 * because a create nobody counted would be storage nobody bounded.
 */
export function judgeProposalPush(
  command: RefCommand,
  login: string,
  quota: { open: number | undefined },
): { judgement: "JUDGEMENT_ALLOW" | "JUDGEMENT_REFUSE"; reason?: string } {
  const namespace = proposalNamespaceFor(login);
  if (!command.refname.startsWith(namespace) || command.refname.length === namespace.length) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: `A proposal is pushed as ${namespace}<name>; ${command.refname} is not yours.`,
    };
  }

  const creating = command.oldObjectId === undefined && command.newObjectId !== undefined;
  if (!creating) return { judgement: "JUDGEMENT_ALLOW" };

  if (quota.open === undefined) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: "The proposal quota cannot be checked, so no branch is created.",
    };
  }

  if (quota.open >= PROPOSAL_QUOTA) {
    return {
      judgement: "JUDGEMENT_REFUSE",
      reason: `You already hold ${PROPOSAL_QUOTA} open proposals in this repository; close one to open another.`,
    };
  }

  quota.open += 1;
  return { judgement: "JUDGEMENT_ALLOW" };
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
