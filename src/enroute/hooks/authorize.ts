import {
  encodeAuthorizeDenied,
  encodeAuthorizeGranted,
  type AccessName,
  type AuthorizeCall,
  type HookHeader,
} from "./codec";
import { verifyToken } from "./token";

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
   * D10 says a push may not create a repository, which needs this answer. It is
   * not wired yet — the registry arrives with the Enroute gRPC client. Until
   * then an authorised writer could mint a repository by pushing, which is one
   * reason hooks remain opt-in.
   */
  repoExists?: (repoKey: string) => boolean;
}

export function decideAuthorize(
  call: AuthorizeCall,
  deps: AuthorizeDeps,
  now: number,
): Uint8Array {
  const repoKey = repoKeyFromPath(call.repoPath);

  const secret = deps.tokenSecret;
  if (!secret) {
    console.error("[authorize] no token secret configured; refusing the request");
    return unauthorised(HELP_MISCONFIGURED);
  }

  const token = credentialOf(call.headers);
  if (!token) return unauthorised(HELP);

  const result = verifyToken(token, secret, now);
  if (!result.ok) {
    // Logged, never returned: which check failed is not the caller's business.
    console.warn(`[authorize] token rejected: ${result.reason}`);
    return unauthorised(HELP);
  }

  // Only asked when the registry exists. Answering NOT_FOUND ahead of
  // UNAUTHORIZED is also a disclosure choice, and we always authenticate first.
  if (deps.repoExists && !deps.repoExists(repoKey)) {
    return encodeAuthorizeDenied({ denial: "DENIAL_NOT_FOUND" });
  }

  if (!mayAccess(result.claims.groups, repoKey, call.access)) {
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
 * Pull the access token out of the Git request headers.
 *
 * Git sends `Basic base64(<user>:<password>)` and `gh` sends `Bearer`. The
 * username is ignored on purpose: the Git client is the one party that must not
 * be believed about who it is, so identity comes from the token's claims.
 */
function credentialOf(headers: HookHeader[]): string | undefined {
  const authorization = headers.find(
    (header) => header.name.toLowerCase() === "authorization",
  )?.value;

  if (!authorization) return undefined;

  const separator = authorization.indexOf(" ");
  if (separator === -1) return undefined;

  const scheme = authorization.slice(0, separator).toLowerCase();
  const value = authorization.slice(separator + 1).trim();
  if (value === "") return undefined;

  if (scheme === "bearer") return value;
  if (scheme !== "basic") return undefined;

  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.fromBase64(value));
  } catch {
    return undefined;
  }

  const colon = decoded.indexOf(":");
  return colon === -1 ? decoded : decoded.slice(colon + 1);
}

/**
 * Group claims decide access: `korrekt:<owner>:write` implies read.
 *
 * An unspecified access is refused rather than guessed at, because Enroute
 * never sends it and treating it as "read" would be inventing an answer.
 */
function mayAccess(groups: string[], repoKey: string, access: AccessName): boolean {
  if (access === "ACCESS_UNSPECIFIED") return false;

  const owner = repoKey.split("/")[0] ?? "";

  if (groups.includes(`korrekt:${owner}:write`)) return true;
  if (access === "ACCESS_WRITE") return false;

  return groups.includes(`korrekt:${owner}:read`);
}
