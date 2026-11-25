import { createZip } from "../ci/zip";
import { apiWith, type LeasedJob, type LeaseResponse } from "./api";
import { token, url } from "./config";

/** The clone, the steps and the artifacts: everything that touches the machine itself. */

/**
 * Where this worker clones from, when the lease's URL is not reachable from inside its
 * own network. The lease names the public URL because that is what a person uses; a
 * worker in a container cannot resolve `*.localhost` (glibc answers `::1` for every such
 * name), so it is told the internal address instead. Unset means "use the lease".
 */
const cloneBase = process.env.KORREKT_RUNNER_GIT_URL?.replace(/\/+$/, "");

/** The workspace is a fresh checkout per job, so a step cannot see another job's files. */
export async function prepareWorkspace(leaseResponse: LeaseResponse): Promise<string> {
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
export async function runStep(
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
