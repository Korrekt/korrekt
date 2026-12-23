import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

import { createZip } from "../ci/zip";
import { apiWith, type LeasedJob, type LeaseResponse } from "./api";
import { token, url, workspaceRoot } from "./config";

/** The clone, the steps and the artifacts: everything that touches the machine itself. */

/**
 * Where this worker clones from, when the lease's URL is not reachable from inside its
 * own network. The lease names the public URL because that is what a person uses; a
 * worker in a container cannot resolve `*.localhost` (glibc answers `::1` for every such
 * name), so it is told the internal address instead. Unset means "use the lease".
 */
const cloneBase = process.env.KORREKT_RUNNER_GIT_URL?.replace(/\/+$/, "");

/**
 * A fresh directory for one job under the shared root (#20).
 *
 * The workspace is a fresh checkout per job, so a step cannot see another job's files.
 * It lives under `workspaceRoot` rather than wherever `mktemp` would put it because a step
 * container mounts it by path on the host's daemon: the directory has to be the same one
 * on both sides of the socket. A root the worker cannot write is a misconfigured mount,
 * and the message says which path to look at.
 */
export async function newWorkspaceDir(): Promise<string> {
  return mkdtemp(join(workspaceRoot, "job-")).catch((error: unknown) => {
    throw new Error(
      `could not create a workspace in ${workspaceRoot}: ${(error as Error).message}`,
    );
  });
}

export async function prepareWorkspace(leaseResponse: LeaseResponse): Promise<string> {
  const workspace = await newWorkspaceDir();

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
 * The `docker run` arguments for one step.
 *
 * The workspace is mounted by its own path: the daemon is the host's, so it resolves that
 * path outside this worker's filesystem, which is why the workspace has to sit under the
 * shared root (#20).
 */
export function stepArgs(
  repoKey: string,
  job: LeasedJob,
  step: { run: string; name?: string },
  workspace: string,
  credential: string,
): string[] {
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
  return args;
}

/** The `docker run` arguments that empty a workspace, as root. */
export function cleanupArgs(workspace: string, image: string): string[] {
  return [
    "run",
    "--rm",
    "--user",
    "0:0",
    "-v",
    `${workspace}:/workspace`,
    image,
    "sh",
    "-c",
    "rm -rf /workspace/* /workspace/.[!.]* /workspace/..?*",
  ];
}

/**
 * Removes a job's workspace, and says why when it could not.
 *
 * A step runs as the user its image names (usually root), so a directory it creates inside
 * the workspace belongs to that user and `rm -rf` as the worker's own uid fails on what is
 * inside it, leaving the workspace behind. The contents are therefore removed as root
 * inside a container that mounts the same directory, and the worker's own `rm -rf` then
 * only has the empty top directory to take. A failure is returned as a sentence rather
 * than swallowed (#20).
 */
export async function removeWorkspace(
  workspace: string,
  image: string,
): Promise<string | undefined> {
  let inside = "";
  try {
    const container = Bun.spawn(["docker", ...cleanupArgs(workspace, image)], {
      stdout: "ignore",
      stderr: "pipe",
      env: { ...process.env, DOCKER_CLI_HINTS: "false" },
    });
    const stderr = (
      await new Response(container.stderr as ReadableStream<Uint8Array>).text()
    ).trim();
    const exitCode = await container.exited;
    if (exitCode !== 0) inside = stderr || `the cleanup container exited ${exitCode}`;
  } catch (error) {
    inside = (error as Error).message;
  }

  const removed = await Bun.$`rm -rf ${workspace}`.quiet().nothrow();
  if (removed.exitCode === 0) return undefined;
  const reason = removed.stderr.toString().trim() || inside || `rm exited ${removed.exitCode}`;
  return `could not remove ${workspace}: ${reason}`;
}

/**
 * One step, one container. The workspace is mounted at /workspace, the job's env is passed
 * through, and the step's exit code is the container's — so `set -e` semantics come for
 * free from the shell rather than from us.
 */
export async function runStep(
  repoKey: string,
  job: LeasedJob,
  step: { run: string; name?: string },
  workspace: string,
  credential: string,
  onOutput: (chunk: string) => void,
): Promise<number> {
  const args = stepArgs(repoKey, job, step, workspace, credential);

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
export async function uploadArtifacts(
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
