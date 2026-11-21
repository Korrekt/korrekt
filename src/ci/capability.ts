/**
 * A CI job receives a short-lived capability (0046).
 *
 * A long-lived repository token inside a build is the most valuable thing in an untrusted
 * process: it lands in logs, caches and pull requests that influence the build. A
 * capability is a normal access token — same format, same secret, verified by the same
 * `verifyToken` — whose claims name exactly one job and expire in minutes. Nothing
 * long-lived exists to steal, and a leaked capability names one job that has already
 * finished.
 *
 * The claim carries the facts a policy needs (repository, commit, ref, protected state,
 * pipeline, job). The *actor* Enroute echoes into `pre_receive` carries the same facts,
 * because the hook is a different call and only sees the actor string: `authorize` is where
 * we produce it, and Enroute treats it as opaque. Encoding the facts there is what lets a
 * push be judged without the token ever being replayed.
 */

import {
  isJobCapabilityClaim,
  mintToken,
  type JobCapabilityClaim,
  type TokenClaims,
} from "../enroute/hooks/token";

/**
 * Fifteen minutes is long enough for the ordinary job and short enough that a leaked
 * capability is stale before it is useful. The lease raises it to the job's own timeout so
 * a slow job does not lose the credential halfway through; nothing can raise it past the
 * cap.
 */
export const CAPABILITY_LIFETIME_SECONDS = 15 * 60;
export const CAPABILITY_MAX_LIFETIME_SECONDS = 60 * 60;

/** A distinctive prefix, so an ordinary token's `sub` cannot be mistaken for a capability. */
export const CAPABILITY_ACTOR_PREFIX = "korrekt:capability:";

export interface MintCapabilityInput extends JobCapabilityClaim {
  secret: string;
  now: number;
  /**
   * The account that holds the job's lease. A capability reports the same jobs the lease
   * names, so it must speak as that account.
   */
  login: string;
  lifetimeSeconds?: number;
  /** Injectable so a test can pin the revocation handle. */
  jti?: string;
}

export interface MintedCapability {
  token: string;
  claims: TokenClaims & { capability: JobCapabilityClaim };
  /** Unix seconds, also the `exp` claim. */
  expiresAt: number;
  /** What Enroute will echo as the actor of this capability's Git requests. */
  actor: string;
}

function factsOf(
  input: Pick<
    JobCapabilityClaim,
    | "repo"
    | "sha"
    | "ref"
    | "refProtected"
    | "pipeline"
    | "pipelineNumber"
    | "job"
    | "jobName"
  >,
): JobCapabilityClaim {
  return {
    repo: input.repo,
    sha: input.sha,
    ref: input.ref,
    refProtected: input.refProtected,
    pipeline: input.pipeline,
    pipelineNumber: input.pipelineNumber,
    job: input.job,
    jobName: input.jobName,
  };
}

export function mintCapability(input: MintCapabilityInput): MintedCapability {
  const facts = factsOf(input);
  if (!isJobCapabilityClaim(facts)) {
    throw new Error("refusing to mint a capability with an unreadable claim");
  }

  const jti = input.jti ?? crypto.randomUUID();
  const requested = input.lifetimeSeconds ?? CAPABILITY_LIFETIME_SECONDS;
  const lifetime = Math.min(
    CAPABILITY_MAX_LIFETIME_SECONDS,
    Math.max(60, Math.floor(requested)),
  );
  const actor = capabilityActor(facts);

  const claims = {
    // The subject is the actor Enroute echoes to `pre_receive`; it is the whole capability
    // in one opaque string, so the hook needs no lookup and keeps no state.
    sub: actor,
    login: input.login,
    groups: [],
    capability: facts,
    exp: input.now + lifetime,
    iat: input.now,
    jti,
  } satisfies TokenClaims & { capability: JobCapabilityClaim };

  return {
    token: mintToken(claims, input.secret),
    claims,
    expiresAt: claims.exp,
    actor,
  };
}

/**
 * The capability facts, packed into the actor Enroute echoes to `pre_receive`.
 *
 * Base64 of JSON rather than a delimited string because refs and job names carry the
 * delimiters; the payload is small, and the size is bounded by the claim's own limits.
 */
export function capabilityActor(claim: JobCapabilityClaim): string {
  const compact = {
    r: claim.repo,
    s: claim.sha,
    f: claim.ref,
    p: claim.refProtected,
    l: claim.pipeline,
    n: claim.pipelineNumber,
    j: claim.job,
    m: claim.jobName,
  };
  return `${CAPABILITY_ACTOR_PREFIX}${new TextEncoder()
    .encode(JSON.stringify(compact))
    .toBase64()
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")}`;
}

/** The inverse. Anything that does not validate is not a capability actor. */
export function parseCapabilityActor(actor: string | undefined): JobCapabilityClaim | undefined {
  if (!actor || !actor.startsWith(CAPABILITY_ACTOR_PREFIX)) return undefined;

  const part = actor.slice(CAPABILITY_ACTOR_PREFIX.length);
  if (part === "" || part.length > 2048) return undefined;

  let parsed: unknown;
  try {
    const standard = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
    parsed = JSON.parse(new TextDecoder().decode(Uint8Array.fromBase64(padded)));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;

  const compact = parsed as Record<string, unknown>;
  const claim: JobCapabilityClaim = {
    repo: compact.r as string,
    sha: compact.s as string,
    ref: compact.f as string,
    refProtected: compact.p as boolean,
    pipeline: compact.l as string,
    pipelineNumber: compact.n as number,
    job: compact.j as string,
    jobName: compact.m as string,
  };
  return isJobCapabilityClaim(claim) ? claim : undefined;
}
