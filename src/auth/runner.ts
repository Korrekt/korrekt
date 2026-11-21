/**
 * Runner credentials, the policy half (D43).
 *
 * A pipeline worker is not a person. It gets a token that names one repository, may read
 * that repository so it can clone it, and may lease and report that repository's jobs —
 * and it may do nothing else. `hooks/token.ts` owns the claim's shape, because that is
 * where every token is parsed; this module is what the authorize hook, the REST tier and
 * the worker all ask when they need the same answer.
 *
 * The rule D43 states is one line of code: a runner credential may `upload-pack` its own
 * repository and nothing else. `ACCESS_READ` is `upload-pack`, so refusing every
 * `ACCESS_WRITE` is what stops a build machine rewriting the source it is testing.
 */

import {
  isJobCapabilityClaim,
  isRunnerClaim,
  mintToken,
  type JobCapabilityClaim,
  type RunnerClaim,
  type TokenClaims,
} from "../enroute/hooks/token";

export type RunnerScope =
  /** An ordinary person token, which keeps every permission it had before D43. */
  | { kind: "person" }
  /**
   * A scoped worker credential. A CI job's capability (0046) is the same scope with a
   * narrower bound: `capability` names the one job it may act for, while the repository is
   * all an ordinary runner token (D43) knows. Keeping one kind is deliberate — every
   * helper that already refuses a runner on a person's route keeps refusing a capability,
   * so a route cannot widen one by forgetting the other exists.
   */
  | { kind: "runner"; repo: string; capability?: JobCapabilityClaim }
  /**
   * A claim `verifyToken` should already have refused. It is carried rather than thrown
   * away so a caller that skipped verification cannot treat a broken claim as a person.
   */
  | { kind: "invalid" };

export function runnerScopeOf(
  claims: Pick<TokenClaims, "runner" | "capability"> | null | undefined,
): RunnerScope {
  const capability = claims?.capability;
  if (capability !== undefined) {
    if (!isJobCapabilityClaim(capability)) return { kind: "invalid" };
    return { kind: "runner", repo: capability.repo, capability };
  }

  const runner = claims?.runner;
  if (runner === undefined) return { kind: "person" };
  if (!isRunnerClaim(runner)) return { kind: "invalid" };
  return { kind: "runner", repo: runner.repo };
}

/** The job a capability is bound to, or `undefined` for a person or an ordinary runner. */
export function capabilityOf(
  scope: RunnerScope,
): JobCapabilityClaim | undefined {
  return scope.kind === "runner" ? scope.capability : undefined;
}

/** A credential per machine, not per fleet: long enough to be useful, short enough to retire. */
export const RUNNER_TOKEN_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
export const RUNNER_TOKEN_MAX_LIFETIME_SECONDS = 90 * 24 * 60 * 60;

export interface MintRunnerInput {
  secret: string;
  /** The one repository the credential is for. */
  repo: string;
  now: number;
  lifetimeSeconds?: number;
  /** Injectable so a test can pin the revocation handle. */
  jti?: string;
}

export interface MintedRunnerToken {
  token: string;
  claims: TokenClaims & { runner: RunnerClaim };
  /** Unix seconds, also the `exp` claim. */
  expiresAt: number;
}

/**
 * Mint a credential that can lease and report one repository's jobs and cannot push.
 *
 * `groups` is empty on purpose: a runner credential that carried a group would be a
 * person's token with extra steps, and `verifyToken` refuses that combination outright.
 */
export function mintRunnerToken(input: MintRunnerInput): MintedRunnerToken {
  if (!isRunnerClaim({ repo: input.repo })) {
    throw new Error(`not a repository key: ${input.repo}`);
  }

  const jti = input.jti ?? crypto.randomUUID();
  const requested = input.lifetimeSeconds ?? RUNNER_TOKEN_LIFETIME_SECONDS;
  const lifetime = Math.min(
    RUNNER_TOKEN_MAX_LIFETIME_SECONDS,
    Math.max(60, Math.floor(requested)),
  );

  const claims = {
    // The subject names the repository, so an audit line says what the credential was for.
    sub: `runner:${input.repo}`,
    // Unique per minted credential: lease ownership is checked against the account that
    // took the lease (D41), and two machines must not be able to hold one lease.
    login: `runner-${jti.slice(0, 8)}`,
    groups: [],
    runner: { repo: input.repo },
    exp: input.now + lifetime,
    iat: input.now,
    jti,
  } satisfies TokenClaims & { runner: RunnerClaim };

  return { token: mintToken(claims, input.secret), claims, expiresAt: claims.exp };
}

/**
 * What a runner credential may reach over REST: the runner protocol for its repository.
 *
 * Everything else — issues, pulls, search, the user list, minting another credential — is
 * closed to it even on the repository it names. The path may or may not carry the `/api/v3`
 * mount, because the API host serves the same router unprefixed.
 */
export function runnerProtocolPath(method: string, path: string, repo: string): boolean {
  const bare = path.replace(/^\/api\/v3(?=\/|$)/, "");
  const match = /^\/repos\/([^/]+)\/([^/]+)\/runner(?:\/(.*))?$/.exec(bare);
  if (!match) return false;

  let owner: string;
  let name: string;
  try {
    owner = decodeURIComponent(match[1] ?? "");
    name = decodeURIComponent(match[2] ?? "");
  } catch {
    return false;
  }
  if (`${owner}/${name}` !== repo) return false;

  const rest = match[3] ?? "";
  if (method === "POST" && rest === "lease") return true;
  if (method === "GET" && rest === "status") return true;
  if (method === "POST" && /^jobs\/[^/]+\/(?:heartbeat|logs|complete|artifacts)$/.test(rest)) {
    return true;
  }
  return false;
}

/**
 * The REST a job capability may reach: its own job's lease and report calls, and nothing
 * else — not the lease (that is the worker's own credential), not another job in the same
 * repository, and nothing outside the repository at all.
 */
export function capabilityProtocolPath(
  method: string,
  path: string,
  repo: string,
  jobId: string,
): boolean {
  const bare = path.replace(/^\/api\/v3(?=\/|$)/, "");
  const match = /^\/repos\/([^/]+)\/([^/]+)\/runner(?:\/(.*))?$/.exec(bare);
  if (!match) return false;

  let owner: string;
  let name: string;
  try {
    owner = decodeURIComponent(match[1] ?? "");
    name = decodeURIComponent(match[2] ?? "");
  } catch {
    return false;
  }
  if (`${owner}/${name}` !== repo) return false;

  if (method !== "POST") return false;
  const rest = match[3] ?? "";
  return (
    rest === `jobs/${jobId}/heartbeat` ||
    rest === `jobs/${jobId}/logs` ||
    rest === `jobs/${jobId}/complete` ||
    rest === `jobs/${jobId}/artifacts`
  );
}

/** The refusal a runner credential gets anywhere but the runner protocol (D43). */
export function runnerOnlyMessage(repo: string): string {
  return (
    `This is a runner credential for ${repo}. It may read ${repo} over Git and lease and ` +
    `report that repository's jobs; it cannot push and cannot use the rest of the API.`
  );
}

/**
 * Whether a token *says* it is a runner credential, read without verifying it.
 *
 * Only a worker uses this, and only to decide how to behave: a runner token has one
 * repository and no discovery, so the worker wants to know before it polls. Nothing here
 * grants anything — the server verifies the signature and enforces the claim, and a token
 * that lies about being scoped is refused by the forge, not trusted by it.
 */
export function looksLikeRunnerToken(token: string): boolean {
  const payloadPart = token.split(".")[1];
  if (!payloadPart) return false;

  try {
    const standard = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
    const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
    const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.fromBase64(padded))) as {
      runner?: unknown;
    };
    return typeof parsed === "object" && parsed !== null && parsed.runner !== undefined;
  } catch {
    return false;
  }
}
