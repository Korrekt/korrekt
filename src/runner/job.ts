import { apiWith, type LeaseResponse } from "./api";
import { keepWorkspaces, token } from "./config";
import { prepareWorkspace, removeWorkspace, runStep, uploadArtifacts } from "./workspace";

/** One leased job, from its heartbeat to the result the server records. */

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
export function startHeartbeat(credential: string, repoKey: string, jobId: string): () => void {
  const timer = setInterval(() => {
    void apiWith(credential, repoKey, `/runner/jobs/${jobId}/heartbeat`, {
      method: "POST",
    }).catch(() => undefined);
  }, 30_000);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function runJob(repoKey: string, leaseResponse: LeaseResponse): Promise<boolean> {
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

  // Removes the workspace once, before the job is reported, so a failure to remove it is
  // written to the job's log instead of disappearing with the process (#20). The log route
  // only takes chunks while the job is running, which is why this is not in `finally`
  // alone.
  let cleaned = false;
  const cleanUp = async (): Promise<void> => {
    if (cleaned || !workspace || keepWorkspaces) return;
    cleaned = true;
    const problem = await removeWorkspace(workspace, job.image);
    if (problem) {
      console.error(`job ${job.name} (${job.id.slice(0, 8)}): ${problem}`);
      onOutput(`\nworkspace cleanup failed: ${problem}\n`);
    }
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
        await cleanUp();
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

    await cleanUp();
    await flush();
    reported = true;
    await complete(jobCredential, repoKey, job.id, { conclusion: "success", exit_code: 0 });
    return true;
  } catch (error) {
    const message = (error as Error).message;
    console.error(`job ${job.name} did not finish: ${message}`);
    if (!reported) {
      onOutput(`\nrunner error: ${message}\n`);
      await cleanUp();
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
    // For the paths that never reported, where no log can carry the failure any more.
    await cleanUp();
  }
}
