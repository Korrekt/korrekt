#!/usr/bin/env bun
/**
 * The Korrekt runner (D39, D41).
 *
 * A worker, not a service: it leases one job at a time, runs the job's steps in a container
 * on its own Docker socket, streams the output back, and reports the result. It never opens
 * the data directory and never writes the store — the API is the only way in, which is what
 * keeps D12 true (a runner is another process, not another writer).
 *
 * `--ephemeral` claims one job and exits, so a worker maps one-to-one onto a disposable VM;
 * that is how an autoscaler (ASG, ECS, K8s) drives it without Korrekt shipping a cloud
 * driver.
 *
 *     KORREKT_URL=https://forge.example KORREKT_TOKEN=... bun run runner
 *     KORREKT_URL=... KORREKT_TOKEN=... bun run runner --ephemeral
 *
 * The credential is a runner token (D43): it names exactly one repository, it can read
 * that repository so the job can clone it, and it can lease and report that repository's
 * jobs. It cannot push, which is the point — a build machine that can rewrite the source it
 * is testing is a build machine that eventually does. `KORREKT_RUNNER_REPO` names the
 * repository the token is scoped to; an opaque personal access token still works, and then
 * an empty `KORREKT_RUNNER_REPO` means every repository it can reach, discovered through
 * `/api/v3/user/repos` and tried in turn until one leases.
 *
 * A worker with neither a credential nor a repository names nothing and serves nothing, so
 * it says so once and stays up. It deliberately does not mint a person-shaped credential to
 * discover its way in: since 0069 a signed claim that is not a machine claim is refused, and
 * the loop that used to issue one just produced a 401 every few seconds.
 */

export {};

import { createZip } from "../ci/zip";
import {
  RUNNER_TOKEN_LIFETIME_SECONDS,
  looksLikeRunnerToken,
  mintRunnerToken,
} from "../auth/runner";

const url = (process.env.KORREKT_URL ?? "http://github.localhost").replace(/\/+$/, "");
const runnerName = process.env.KORREKT_RUNNER_NAME ?? `runner-${osHostname()}-${process.pid}`;
/**
 * The one repository this worker serves. Required with a runner token (it *is* the scope),
 * and optional with a person's write token, where empty means every repository that token
 * can write to.
 */
const configuredRepo = (process.env.KORREKT_RUNNER_REPO ?? "").trim();
const ephemeral = process.argv.includes("--ephemeral");
const pollSeconds = Number(process.env.KORREKT_RUNNER_POLL ?? "5");
const keepWorkspaces = process.env.KORREKT_RUNNER_KEEP === "1";

/** GitHub's maximum page size, and the cap on how many repositories one poll will try. */
const DISCOVERY_LIMIT = 100;

const configuredRunnerToken = (process.env.KORREKT_RUNNER_TOKEN ?? "").trim();
let token = configuredRunnerToken || (process.env.KORREKT_TOKEN ?? "").trim();
/**
 * Whether the credential is a scoped runner token (D43) rather than a person's write token.
 *
 * It decides one thing: a refusal is fatal instead of "try the next repository", because a
 * runner token has exactly one repository and no fallback.
 */
// A token that carries the claim is scoped whether it arrived in `KORREKT_RUNNER_TOKEN`
// or the older `KORREKT_TOKEN`, so a dev stack that forwards one name still behaves.
let scopedCredential = looksLikeRunnerToken(token);

/** Set when the worker has nothing to serve; it then waits instead of polling a refusal. */
let idle = false;

if (!token) {
  const secret = process.env.KORREKT_TOKEN_SECRET ?? "";
  if (!secret) {
    console.error(
      "KORREKT_RUNNER_TOKEN is required; a worker authenticates with a runner token (D43).",
    );
    process.exit(2);
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!configuredRepo) {
    // `docker compose up -d` cannot know a repository key before anyone has created one. A
    // worker that exits would restart-loop, and one that invents a credential would be
    // refused (0069), so it stays up and quiet until it is told what to serve.
    idle = true;
    console.warn(
      "no KORREKT_RUNNER_TOKEN and no KORREKT_RUNNER_REPO: nothing to serve. Set\n" +
        "KORREKT_RUNNER_REPO=owner/name to mint a scoped credential from KORREKT_TOKEN_SECRET\n" +
        "(development only), or set KORREKT_RUNNER_TOKEN for a deployment's credential (D43),\n" +
        "then restart this worker.",
    );
  } else {
    const minted = mintRunnerToken({
      secret,
      repo: configuredRepo,
      now: nowSeconds,
      lifetimeSeconds: RUNNER_TOKEN_LIFETIME_SECONDS,
    });
    token = minted.token;
    scopedCredential = true;
    console.log(
      `no KORREKT_RUNNER_TOKEN: minted a runner token for ${configuredRepo} from KORREKT_TOKEN_SECRET (development only)`,
    );
  }
}

if (scopedCredential && !configuredRepo) {
  // Discovery asks `/user/repos`, a person's route, which a runner token may not use. Saying
  // so once at startup beats polling an empty answer forever.
  console.error(
    "KORREKT_RUNNER_REPO is required with a runner token: the credential is scoped to one\n" +
      "repository, and listing the ones a person can write to is not something it may do.",
  );
  process.exit(2);
}

function osHostname(): string {
  try {
    return require("node:os").hostname() as string;
  } catch {
    return "worker";
  }
}

interface LeasedJob {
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

interface LeaseResponse {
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

async function apiWith(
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
class Refused extends Error {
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
function refusalHelp(error: Refused): string {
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
async function nextLease(): Promise<{ repo: string; lease: LeaseResponse } | undefined> {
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

async function sendLog(
  credential: string,
  repoKey: string,
  jobId: string,
  chunk: string,
): Promise<void> {
  if (!chunk) return;
  await apiWith(credential, repoKey, `/runner/jobs/${jobId}/logs`, {
    method: "POST",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: chunk,
  });
}

/**
 * Reports the result. A refused report is thrown rather than swallowed: a worker that says
 * "succeeded" locally while the server never heard it is worse than one that fails loudly.
 */
async function complete(
  credential: string,
  repoKey: string,
  jobId: string,
  body: { conclusion: string; exit_code?: number; error?: string },
): Promise<void> {
  const response = await apiWith(credential, repoKey, `/runner/jobs/${jobId}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`the server refused the result: ${response.status} ${await response.text()}`);
  }
}

/** Keeps the lease alive while a slow step runs; the server reclaims the job otherwise. */
function startHeartbeat(credential: string, repoKey: string, jobId: string): () => void {
  const timer = setInterval(() => {
    void apiWith(credential, repoKey, `/runner/jobs/${jobId}/heartbeat`, {
      method: "POST",
    }).catch(() => undefined);
  }, 30_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Where this worker clones from, when the lease's URL is not reachable from inside its
 * own network. The lease names the public URL because that is what a person uses; a
 * worker in a container cannot resolve `*.localhost` (glibc answers `::1` for every such
 * name), so it is told the internal address instead. Unset means "use the lease".
 */
const cloneBase = process.env.KORREKT_RUNNER_GIT_URL?.replace(/\/+$/, "");

/** The workspace is a fresh checkout per job, so a step cannot see another job's files. */
async function prepareWorkspace(leaseResponse: LeaseResponse): Promise<string> {
  const dir = await Bun.$`mktemp -d`.text();
  const workspace = dir.trim();

  const target = cloneBase
    ? leaseResponse.checkout.url.replace(/^[a-z]+:\/\/[^/]+/i, cloneBase)
    : leaseResponse.checkout.url;
  // The job's capability, not the worker's token: the checkout is inside the untrusted
  // process, and the credential it can copy from `.git/config` must name one job (0046).
  const credential = leaseResponse.capability?.token ?? token;
  const checkoutUrl = target.replace("://", `://x-access-token:${credential}@`);
  await Bun.$`git clone --quiet --no-checkout ${checkoutUrl} ${workspace}`.quiet();
  await Bun.$`git -C ${workspace} checkout --quiet ${leaseResponse.checkout.sha}`.quiet();
  return workspace;
}

/**
 * One step, one container. The workspace is mounted at /workspace, the job's env is passed
 * through, and the step's exit code is the container's — so `set -e` semantics come for
 * free from the shell rather than from us.
 */
async function runStep(
  repoKey: string,
  job: LeasedJob,
  step: { run: string; name?: string },
  workspace: string,
  credential: string,
  onOutput: (chunk: string) => void,
): Promise<number> {
  const args = ["run", "--rm", "-v", `${workspace}:/workspace`, "-w", "/workspace"];
  for (const [name, value] of Object.entries(job.env)) args.push("-e", `${name}=${value}`);
  args.push(
    "-e",
    `KORREKT_SHA=${job.sha}`,
    "-e",
    `KORREKT_REF=${job.ref}`,
    "-e",
    `KORREKT_REPO=${repoKey}`,
    // The job credential and where to exchange it for an OIDC token (0046, 0047). A step
    // pushes with the first and authenticates to a vault or cloud with the second.
    "-e",
    `KORREKT_CAPABILITY=${credential}`,
    "-e",
    `KORREKT_OIDC_TOKEN_URL=${url}/.well-known/ci/token`,
    // Tools behave better when they know they are in CI; every other forge sets this.
    "-e",
    "CI=true",
  );
  args.push(job.image, "sh", "-e", "-c", step.run);

  const container = Bun.spawn(["docker", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, DOCKER_CLI_HINTS: "false" },
  });

  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) onOutput(decoder.decode(value, { stream: true }));
    }
  };

  await Promise.all([
    pump(container.stdout as ReadableStream<Uint8Array>),
    pump(container.stderr as ReadableStream<Uint8Array>),
  ]);
  const exitCode = await container.exited;
  onOutput(`\n`);
  return exitCode;
}

/**
 * Zips each declared artifact path out of the workspace and uploads it.
 *
 * Paths are globs relative to the workspace (`dist`, `dist/**`, `*.log`), so a job decides
 * what leaves the machine and nothing else does. `.git` is never included: it is the
 * repository, not a build output.
 */
async function uploadArtifacts(
  credential: string,
  repoKey: string,
  job: LeasedJob,
  workspace: string,
  onOutput: (chunk: string) => void,
): Promise<void> {
  const MAX_BYTES = 90 * 1024 * 1024;

  for (const declared of job.artifacts) {
    const pattern = declared.replace(/\/+$/, "");
    if (!pattern || pattern.startsWith("/") || pattern.includes("..")) {
      onOutput(`artifact ${declared}: refused (must be a relative path)\n`);
      continue;
    }

    const glob = new Bun.Glob(
      pattern.endsWith("**") ? pattern : `${pattern}${pattern.includes("*") ? "" : "/**"}`,
    );
    const entries: Array<{ name: string; data: Uint8Array }> = [];
    let total = 0;
    let skipped = 0;

    for await (const relative of glob.scan({ cwd: workspace, dot: true, onlyFiles: true })) {
      if (relative === ".git" || relative.startsWith(".git/")) continue;
      const file = Bun.file(`${workspace}/${relative}`);
      const size = file.size;
      if (total + size > MAX_BYTES) {
        skipped++;
        continue;
      }
      entries.push({ name: relative, data: new Uint8Array(await file.arrayBuffer()) });
      total += size;
    }

    if (entries.length === 0) {
      onOutput(`artifact ${declared}: nothing matched\n`);
      continue;
    }

    const zip = createZip(entries);
    const response = await apiWith(
      credential,
      repoKey,
      `/runner/jobs/${job.id}/artifacts?name=${encodeURIComponent(declared)}`,
      {
        method: "POST",
        headers: { "content-type": "application/zip" },
        body: zip.buffer as ArrayBuffer,
      },
    );
    if (!response.ok) {
      onOutput(`artifact ${declared}: upload failed (${response.status})\n`);
      continue;
    }
    onOutput(
      `artifact ${declared}: ${entries.length} file(s), ${total} bytes${skipped > 0 ? `, ${skipped} skipped (over the size cap)` : ""}\n`,
    );
  }
}

async function runJob(repoKey: string, leaseResponse: LeaseResponse): Promise<boolean> {
  let reported = false;
  const { job } = leaseResponse;
  // The job's capability is what the build sees; the enrolment token only leases (0046).
  const jobCredential = leaseResponse.capability?.token ?? token;
  const stopHeartbeat = startHeartbeat(jobCredential, repoKey, job.id);
  let workspace: string | undefined;
  let buffered = "";

  // Chunks are queued in order and awaited before the result is reported: a worker that
  // exits with its last chunk in flight loses the part of the log a person most wants.
  let pending: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    if (!buffered) return pending;
    const chunk = buffered;
    buffered = "";
    pending = pending.then(() =>
      sendLog(jobCredential, repoKey, job.id, chunk).catch(() => undefined),
    );
    return pending;
  };

  const onOutput = (text: string) => {
    buffered += text;
    // Chunked rather than per line: one request per hundred lines, not per line.
    if (buffered.length >= 4096) void flush();
  };

  console.log(`job ${job.name} (${job.id.slice(0, 8)}) on ${job.image}`);

  try {
    workspace = await prepareWorkspace(leaseResponse);
    onOutput(`$ checkout ${job.sha.slice(0, 7)} (${job.ref})\n`);

    const deadline = Date.now() + job.timeout_seconds * 1000;
    for (const [index, step] of job.steps.entries()) {
      if (Date.now() > deadline) {
        throw new Error(`timed out after ${job.timeout_seconds}s`);
      }
      onOutput(`\n$ ${step.name ?? `step ${index + 1}`}\n`);
      const exitCode = await runStep(repoKey, job, step, workspace, jobCredential, onOutput);
      if (exitCode !== 0) {
        await flush();
        reported = true;
        await complete(jobCredential, repoKey, job.id, {
          conclusion: "failure",
          exit_code: exitCode,
          error: `step ${index + 1} exited ${exitCode}`,
        });
        return false;
      }
    }

    if (job.artifacts.length > 0) {
      onOutput("\n$ collect artifacts\n");
      await uploadArtifacts(jobCredential, repoKey, job, workspace, onOutput).catch(
        (error: unknown) => {
          // A failed upload must not turn a passing build into a failing one.
          onOutput(`artifact upload failed: ${(error as Error).message}\n`);
        },
      );
    }

    await flush();
    reported = true;
    await complete(jobCredential, repoKey, job.id, { conclusion: "success", exit_code: 0 });
    return true;
  } catch (error) {
    const message = (error as Error).message;
    console.error(`job ${job.name} did not finish: ${message}`);
    if (!reported) {
      onOutput(`\nrunner error: ${message}\n`);
      await flush();
      await complete(jobCredential, repoKey, job.id, {
        conclusion: "failure",
        error: message.slice(0, 500),
      }).catch((reportError: unknown) =>
        console.error(`could not report the failure: ${(reportError as Error).message}`),
      );
    }
    return false;
  } finally {
    stopHeartbeat();
    if (workspace && !keepWorkspaces) {
      await Bun.$`rm -rf ${workspace}`.quiet().catch(() => undefined);
    }
  }
}

if (idle) {
  // An ephemeral worker exists to do one job and exit; a misconfigured one must not hang
  // the autoscaler that started it.
  if (ephemeral) process.exit(2);
  console.log(`runner ${runnerName} → ${url} (idle: nothing configured)`);
  // A pending promise is what keeps the process, and therefore the container, up:
  // `docker compose ps` should show a worker that is up and doing nothing, not a crash loop.
  await new Promise<never>(() => {});
}

console.log(
  `runner ${runnerName} → ${url} (${configuredRepo || "every visible repository"})${ephemeral ? " · ephemeral" : ""}`,
);

if (ephemeral) {
  // One attempt, however many repositories discovery walks.
  let next: Awaited<ReturnType<typeof nextLease>>;
  try {
    next = await nextLease();
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(refusalHelp(error));
    process.exit(3);
  }
  if (!next) {
    console.log("nothing queued");
    process.exit(0);
  }
  // The exit code is the signal an autoscaler or a cron wrapper needs (D41).
  process.exit((await runJob(next.repo, next.lease)) ? 0 : 1);
}

for (;;) {
  try {
    const next = await nextLease();
    if (next) {
      await runJob(next.repo, next.lease);
      continue;
    }
  } catch (error) {
    if (error instanceof Refused) {
      // Stated once and then stopped: a refusal is a credential that cannot work, not a
      // queue that is briefly empty, and polling it forever only buries the reason (D43).
      console.error(refusalHelp(error));
      process.exit(3);
    }
    console.error(`poll failed: ${(error as Error).message}`);
  }
  await Bun.sleep(pollSeconds * 1000);
}
