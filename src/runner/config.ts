import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  RUNNER_TOKEN_LIFETIME_SECONDS,
  looksLikeRunnerToken,
  mintRunnerToken,
} from "../auth/runner";

/**
 * Everything the worker reads from its environment, resolved once at startup.
 *
 * It is a module of its own because the bootstrap has the one side effect that must happen
 * before anything else: a credential that cannot exist ends the process with a code an
 * autoscaler can act on, and a worker with nothing to serve stays up and quiet instead.
 */

export const url = (process.env.KORREKT_URL ?? "http://github.localhost").replace(/\/+$/, "");
export const runnerName =
  process.env.KORREKT_RUNNER_NAME ?? `runner-${osHostname()}-${process.pid}`;
/**
 * The one repository this worker serves. Required with a runner token (it *is* the scope),
 * and optional with a person's write token, where empty means every repository that token
 * can write to.
 */
export const configuredRepo = (process.env.KORREKT_RUNNER_REPO ?? "").trim();
export const ephemeral = process.argv.includes("--ephemeral");
export const pollSeconds = Number(process.env.KORREKT_RUNNER_POLL ?? "5");
export const keepWorkspaces = process.env.KORREKT_RUNNER_KEEP === "1";
/**
 * Where a job's workspace is made (#20).
 *
 * A step mounts the workspace by path (`-v <workspace>:/workspace`) and the Docker daemon
 * resolves that path on the host, not inside this worker. A worker running in a container
 * therefore has to see a host directory at the same path: the documented `docker run`
 * bind-mounts it at the path this names. A worker running directly on the host needs
 * nothing, and the system temp directory is the default.
 */
export const workspaceRoot = resolve(process.env.KORREKT_RUNNER_WORKSPACE_ROOT || tmpdir());

/** GitHub's maximum page size, and the cap on how many repositories one poll will try. */
export const DISCOVERY_LIMIT = 100;

const configuredRunnerToken = (process.env.KORREKT_RUNNER_TOKEN ?? "").trim();
export let token = configuredRunnerToken || (process.env.KORREKT_TOKEN ?? "").trim();
/**
 * Whether the credential is a scoped runner token (D43) rather than a person's write token.
 *
 * It decides one thing: a refusal is fatal instead of "try the next repository", because a
 * runner token has exactly one repository and no fallback.
 */
// A token that carries the claim is scoped whether it arrived in `KORREKT_RUNNER_TOKEN`
// or the older `KORREKT_TOKEN`, so a dev stack that forwards one name still behaves.
export let scopedCredential = looksLikeRunnerToken(token);

/** Set when the worker has nothing to serve; it then waits instead of polling a refusal. */
export let idle = false;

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
