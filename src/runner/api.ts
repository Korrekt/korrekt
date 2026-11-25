import {
  DISCOVERY_LIMIT,
  configuredRepo,
  runnerName,
  scopedCredential,
  token,
  url,
} from "./config";

/** The worker's side of the API: lease, discover, and say why a refusal is final. */

export interface LeasedJob {
  id: string;
  name: string;
  image: string;
  steps: Array<{ run: string; name?: string }>;
  env: Record<string, string>;
  timeout_seconds: number;
  artifacts: string[];
  sha: string;
  ref: string;
}

export interface LeaseResponse {
  job: LeasedJob;
  lease_seconds: number;
  checkout: { url: string; sha: string; ref: string };
  /**
   * The job's own credential (0046). Everything the untrusted build can see uses this and
   * not the worker's enrolment token: it names this job, expires with the job's timeout,
   * and what it may push is decided by the repository's CI push policy.
   */
  capability?: { token: string; expires_at: string; job_id: string };
}

export async function apiWith(
  credential: string,
  repoKey: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${url}/api/v3/repos/${repoKey}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${credential}`,
      "user-agent": `korrekt-runner/1 ${runnerName}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

/** The worker's own (enrolment) credential: lease and discovery only. */
function api(repoKey: string, path: string, init: RequestInit = {}): Promise<Response> {
  return apiWith(token, repoKey, path, init);
}

/**
 * A refusal of the credential itself, which no amount of polling will fix.
 *
 * It is a class so the loop can tell "this repository will not have me" apart from "the
 * forge is briefly unhappy", and say the first one once instead of every poll (D43).
 */
export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly repo: string,
    readonly body: string,
  ) {
    super(`${status} ${body}`.trim());
  }
}

const REFUSAL_STATUSES = new Set([401, 403, 404]);

async function lease(repoKey: string): Promise<LeaseResponse | undefined> {
  const response = await api(repoKey, "/runner/lease", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runner: runnerName }),
  });
  if (response.status === 204) return undefined;
  if (!response.ok) {
    const detail = await response.text();
    if (REFUSAL_STATUSES.has(response.status)) {
      throw new Refused(response.status, repoKey, detail);
    }
    throw new Error(`lease failed: ${response.status} ${detail}`);
  }
  return (await response.json()) as LeaseResponse;
}

/**
 * What to say when the forge will not have this worker.
 *
 * One message, in the worker's own log, naming the repository and the one thing that is
 * wrong. The alternative — the same 403 once per poll — is how a misconfigured token hides
 * behind a wall of identical lines.
 */
export function refusalHelp(error: Refused): string {
  const where = error.repo || "this worker's repository";
  return [
    `the forge refused this worker's credential (${error.status}) for ${where}.`,
    scopedCredential
      ? "A runner token leases jobs for the one repository it names and nothing else (D43). " +
        "Set KORREKT_RUNNER_REPO to that repository, or mint a credential with " +
        "POST /repos/:owner/:repo/runner/token."
      : `Check KORREKT_TOKEN: it needs write access to ${where}.`,
    error.body ? `  ${error.body.trim().slice(0, 300)}` : "",
  ]
    .filter((line) => line !== "")
    .join("\n");
}

/**
 * Every repository this token can write to, in the order the API lists them.
 *
 * A lease needs write access, so repositories the caller can only read are dropped here
 * rather than discovered as a 403 on the next call.
 */
async function visibleRepositories(): Promise<string[]> {
  const response = await fetch(`${url}/api/v3/user/repos?per_page=${DISCOVERY_LIMIT}`, {
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": `korrekt-runner/1 ${runnerName}`,
    },
  });
  if (!response.ok) {
    const detail = await response.text();
    if (REFUSAL_STATUSES.has(response.status)) throw new Refused(response.status, "", detail);
    throw new Error(`could not list repositories: ${response.status} ${detail}`);
  }
  const listed = (await response.json()) as Array<{
    full_name?: unknown;
    permissions?: { push?: unknown };
  }>;
  return listed
    .filter((entry) => typeof entry.full_name === "string" && entry.permissions?.push !== false)
    .map((entry) => entry.full_name as string)
    .slice(0, DISCOVERY_LIMIT);
}

/** Repositories already reported as unreadable, so a broken one is mentioned once. */
const skipped = new Set<string>();

/**
 * One poll: the configured repository, or every visible repository in turn. Discovery stops
 * at the first job, so a worker serving many repositories still runs one job at a time.
 */
export async function nextLease(): Promise<{ repo: string; lease: LeaseResponse } | undefined> {
  if (configuredRepo) {
    const leased = await lease(configuredRepo);
    return leased ? { repo: configuredRepo, lease: leased } : undefined;
  }

  for (const candidate of await visibleRepositories()) {
    let leased: LeaseResponse | undefined;
    try {
      leased = await lease(candidate);
    } catch (error) {
      // A scoped credential has one repository and no fallback, so a refusal is the end of
      // the road and worth saying once; a person's write token may simply not administer
      // one of the repositories it can see (D41).
      if (error instanceof Refused && (error.status === 401 || scopedCredential)) throw error;
      // One repository this worker cannot lease from must not stall the others.
      if (!skipped.has(candidate)) {
        skipped.add(candidate);
        console.error(`skipping ${candidate}: ${(error as Error).message}`);
      }
      continue;
    }
    skipped.delete(candidate);
    if (leased) return { repo: candidate, lease: leased };
  }
  return undefined;
}
