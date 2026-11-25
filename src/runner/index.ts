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

import { Refused, nextLease, refusalHelp } from "./api";
import { configuredRepo, ephemeral, idle, pollSeconds, runnerName, url } from "./config";
import { runJob } from "./job";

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
