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
 * The token needs write access to the repositories the worker serves. That is the same
 * credential a person would use; scoped runner registration is the next step and is noted
 * in docs/0006-ci.md rather than pretended here.
 *
 * `KORREKT_RUNNER_REPO` is optional: empty means every repository the token can write to,
 * discovered through `/api/v3/user/repos` on each poll and tried in turn until one leases.
 */

export {};

import { createZip } from "../ci/zip";
import { mintToken } from "../enroute/hooks/token";

const url = (process.env.KORREKT_URL ?? "http://github.localhost").replace(/\/+$/, "");
const runnerName = process.env.KORREKT_RUNNER_NAME ?? `runner-${osHostname()}-${process.pid}`;
/** Empty means "every repository this token can write to"; set it to serve exactly one. */
const configuredRepo = (process.env.KORREKT_RUNNER_REPO ?? "").trim();
const ephemeral = process.argv.includes("--ephemeral");
const pollSeconds = Number(process.env.KORREKT_RUNNER_POLL ?? "5");
const keepWorkspaces = process.env.KORREKT_RUNNER_KEEP === "1";

/** GitHub's maximum page size, and the cap on how many repositories one poll will try. */
const DISCOVERY_LIMIT = 100;
/** Only a convenience for a worker that minted its own token; it restarts long before this. */
const MINTED_TOKEN_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

let token = process.env.KORREKT_TOKEN ?? "";

if (!token) {
  const secret = process.env.KORREKT_TOKEN_SECRET ?? "";
  if (!secret) {
    console.error("KORREKT_TOKEN is required; the runner authenticates like any other client.");
    process.exit(2);
  }
  // A dev stack has no way to hand a worker a token before it starts, so the worker mints
  // its own when it is given the signing secret. That secret can mint *any* token, which is
  // why production sets KORREKT_TOKEN instead — see docs/0006-ci.md.
  const nowSeconds = Math.floor(Date.now() / 1000);
  token = mintToken(
    {
      sub: "runner",
      login: "runner",
      groups: ["korrekt:admin"],
      exp: nowSeconds + MINTED_TOKEN_LIFETIME_SECONDS,
      iat: nowSeconds,
      jti: crypto.randomUUID(),
    },
    secret,
  );
  console.log(
    "no KORREKT_TOKEN: minted a worker token from KORREKT_TOKEN_SECRET (development only)",
  );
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
}

async function api(
  repoKey: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(`${url}/api/v3/repos/${repoKey}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": `korrekt-runner/1 ${runnerName}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

async function lease(repoKey: string): Promise<LeaseResponse | undefined> {
  const response = await api(repoKey, "/runner/lease", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ runner: runnerName }),
  });
  if (response.status === 204) return undefined;
  if (!response.ok) {
    throw new Error(`lease failed: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as LeaseResponse;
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
    throw new Error(`could not list repositories: ${response.status} ${await response.text()}`);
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

async function sendLog(repoKey: string, jobId: string, chunk: string): Promise<void> {
  if (!chunk) return;
  await api(repoKey, `/runner/jobs/${jobId}/logs`, {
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
  repoKey: string,
  jobId: string,
  body: { conclusion: string; exit_code?: number; error?: string },
): Promise<void> {
  const response = await api(repoKey, `/runner/jobs/${jobId}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`the server refused the result: ${response.status} ${await response.text()}`);
  }
}

/** Keeps the lease alive while a slow step runs; the server reclaims the job otherwise. */
function startHeartbeat(repoKey: string, jobId: string): () => void {
  const timer = setInterval(() => {
    void api(repoKey, `/runner/jobs/${jobId}/heartbeat`, { method: "POST" }).catch(() => undefined);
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
  // Basic credentials with a token as the password: the same shape a person uses.
  const checkoutUrl = target.replace("://", `://x-access-token:${token}@`);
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

  await Promise.all([pump(container.stdout as ReadableStream<Uint8Array>), pump(container.stderr as ReadableStream<Uint8Array>)]);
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

    const glob = new Bun.Glob(pattern.endsWith("**") ? pattern : `${pattern}${pattern.includes("*") ? "" : "/**"}`);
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
    const response = await api(repoKey, `/runner/jobs/${job.id}/artifacts?name=${encodeURIComponent(declared)}`, {
      method: "POST",
      headers: { "content-type": "application/zip" },
      body: zip.buffer as ArrayBuffer,
    });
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
  const stopHeartbeat = startHeartbeat(repoKey, job.id);
  let workspace: string | undefined;
  let buffered = "";

  // Chunks are queued in order and awaited before the result is reported: a worker that
  // exits with its last chunk in flight loses the part of the log a person most wants.
  let pending: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    if (!buffered) return pending;
    const chunk = buffered;
    buffered = "";
    pending = pending.then(() => sendLog(repoKey, job.id, chunk).catch(() => undefined));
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
      const exitCode = await runStep(repoKey, job, step, workspace, onOutput);
      if (exitCode !== 0) {
        await flush();
        reported = true;
        await complete(repoKey, job.id, {
          conclusion: "failure",
          exit_code: exitCode,
          error: `step ${index + 1} exited ${exitCode}`,
        });
        return false;
      }
    }

    if (job.artifacts.length > 0) {
      onOutput("\n$ collect artifacts\n");
      await uploadArtifacts(repoKey, job, workspace, onOutput).catch((error: unknown) => {
        // A failed upload must not turn a passing build into a failing one.
        onOutput(`artifact upload failed: ${(error as Error).message}\n`);
      });
    }

    await flush();
    reported = true;
    await complete(repoKey, job.id, { conclusion: "success", exit_code: 0 });
    return true;
  } catch (error) {
    const message = (error as Error).message;
    console.error(`job ${job.name} did not finish: ${message}`);
    if (!reported) {
      onOutput(`\nrunner error: ${message}\n`);
      await flush();
      await complete(repoKey, job.id, { conclusion: "failure", error: message.slice(0, 500) }).catch(
        (reportError: unknown) =>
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

console.log(
  `runner ${runnerName} → ${url} (${configuredRepo || "every visible repository"})${ephemeral ? " · ephemeral" : ""}`,
);

if (ephemeral) {
  // One attempt, however many repositories discovery walks.
  const next = await nextLease();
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
    console.error(`poll failed: ${(error as Error).message}`);
  }
  await Bun.sleep(pollSeconds * 1000);
}
