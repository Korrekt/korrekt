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
 */

export {};

import { createZip } from "../ci/zip";

const url = (process.env.KORREKT_URL ?? "http://github.localhost").replace(/\/+$/, "");
const token = process.env.KORREKT_TOKEN ?? "";
const repo = process.env.KORREKT_RUNNER_REPO ?? "";
const runnerName = process.env.KORREKT_RUNNER_NAME ?? `runner-${osHostname()}-${process.pid}`;
const ephemeral = process.argv.includes("--ephemeral");
const pollSeconds = Number(process.env.KORREKT_RUNNER_POLL ?? "5");
const keepWorkspaces = process.env.KORREKT_RUNNER_KEEP === "1";

if (!token) {
  console.error("KORREKT_TOKEN is required; the runner authenticates like any other client.");
  process.exit(2);
}
if (!repo) {
  console.error("KORREKT_RUNNER_REPO is required, e.g. octocat/korrekt.");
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
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${url}/api/v3/repos/${repo}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "user-agent": `korrekt-runner/1 ${runnerName}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

async function lease(): Promise<LeaseResponse | undefined> {
  const response = await api("/runner/lease", {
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

async function sendLog(jobId: string, chunk: string): Promise<void> {
  if (!chunk) return;
  await api(`/runner/jobs/${jobId}/logs`, {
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
  jobId: string,
  body: { conclusion: string; exit_code?: number; error?: string },
): Promise<void> {
  const response = await api(`/runner/jobs/${jobId}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`the server refused the result: ${response.status} ${await response.text()}`);
  }
}

/** Keeps the lease alive while a slow step runs; the server reclaims the job otherwise. */
function startHeartbeat(jobId: string): () => void {
  const timer = setInterval(() => {
    void api(`/runner/jobs/${jobId}/heartbeat`, { method: "POST" }).catch(() => undefined);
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
    `KORREKT_REPO=${repo}`,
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
    const response = await api(`/runner/jobs/${job.id}/artifacts?name=${encodeURIComponent(declared)}`, {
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

async function runJob(leaseResponse: LeaseResponse): Promise<boolean> {
  let reported = false;
  const { job } = leaseResponse;
  const stopHeartbeat = startHeartbeat(job.id);
  let workspace: string | undefined;
  let buffered = "";

  // Chunks are queued in order and awaited before the result is reported: a worker that
  // exits with its last chunk in flight loses the part of the log a person most wants.
  let pending: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    if (!buffered) return pending;
    const chunk = buffered;
    buffered = "";
    pending = pending.then(() => sendLog(job.id, chunk).catch(() => undefined));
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
      const exitCode = await runStep(job, step, workspace, onOutput);
      if (exitCode !== 0) {
        await flush();
        reported = true;
        await complete(job.id, {
          conclusion: "failure",
          exit_code: exitCode,
          error: `step ${index + 1} exited ${exitCode}`,
        });
        return false;
      }
    }

    if (job.artifacts.length > 0) {
      onOutput("\n$ collect artifacts\n");
      await uploadArtifacts(job, workspace, onOutput).catch((error: unknown) => {
        // A failed upload must not turn a passing build into a failing one.
        onOutput(`artifact upload failed: ${(error as Error).message}\n`);
      });
    }

    await flush();
    reported = true;
    await complete(job.id, { conclusion: "success", exit_code: 0 });
    return true;
  } catch (error) {
    const message = (error as Error).message;
    console.error(`job ${job.name} did not finish: ${message}`);
    if (!reported) {
      onOutput(`\nrunner error: ${message}\n`);
      await flush();
      await complete(job.id, { conclusion: "failure", error: message.slice(0, 500) }).catch(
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

console.log(`runner ${runnerName} → ${url} (${repo})${ephemeral ? " · ephemeral" : ""}`);

if (ephemeral) {
  const leased = await lease();
  if (!leased) {
    console.log("nothing queued");
    process.exit(0);
  }
  // The exit code is the signal an autoscaler or a cron wrapper needs (D41).
  process.exit((await runJob(leased)) ? 0 : 1);
}

for (;;) {
  try {
    const leased = await lease();
    if (leased) {
      await runJob(leased);
      continue;
    }
  } catch (error) {
    console.error(`poll failed: ${(error as Error).message}`);
  }
  await Bun.sleep(pollSeconds * 1000);
}
