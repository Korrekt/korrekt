import type { Hono } from "hono";

import { apiError, auditRequest, loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import {
  RUNNER_TOKEN_LIFETIME_SECONDS,
  mintRunnerToken,
  runnerScopeOf,
} from "../../../auth/runner";
import {
  CAPABILITY_LIFETIME_SECONDS,
  CAPABILITY_MAX_LIFETIME_SECONDS,
  mintCapability,
} from "../../../ci/capability";
import { isProtectedRef } from "../../../ci/policy";
import { leaseJob, reapExpired, LEASE_SECONDS } from "../../../ci/queue";
import { jobJson, readJson } from "./shared";
import { iso } from "../helpers";

export function registerRunnerRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

  // ── the runner protocol (D41) ────────────────────────────────────────────
  // A worker leases one job, renews the lease while it works, streams its log, and reports
  // the result. Anything else is the reaper's business.

  /**
   * Mint a runner credential for one repository (D43).
   *
   * Whoever administers the repository may mint one. The credential it returns is
   * strictly weaker than the caller's own — one repository, no push, no person — so this
   * cannot hand out anything the caller did not already hold. Minting per machine is what
   * makes a retired worker revocable alone: its `jti` joins the same revocation list as
   * any other token (D24).
   */
  api.post("/repos/:owner/:repo/runner/token", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    if (!deps.tokenSecret) {
      return apiError(c, 500, "KORREKT_TOKEN_SECRET is not configured, so no token can be minted.");
    }

    const body = (await readJson(c)) ?? {};
    const requested =
      typeof body.expires_in === "number" && Number.isFinite(body.expires_in)
        ? body.expires_in
        : RUNNER_TOKEN_LIFETIME_SECONDS;
    const runner =
      typeof body.runner === "string" && body.runner ? body.runner.slice(0, 80) : undefined;

    const minted = mintRunnerToken({
      secret: deps.tokenSecret,
      repo: loaded.key,
      now: deps.now(),
      lifetimeSeconds: requested,
    });

    await auditRequest(c, deps, {
      action: "token.create",
      scope: loaded.key,
      target: loaded.key,
      detail: { kind: "runner", expires_at: minted.expiresAt, ...(runner ? { runner } : {}) },
    });

    return sendJson(
      c,
      {
        token: minted.token,
        repo: loaded.key,
        login: minted.claims.login,
        expires_at: iso(minted.expiresAt),
        // Named so a client does not have to guess what the credential is for.
        scopes: ["repo:read", "runner:lease", "runner:report"],
        ...(runner ? { runner } : {}),
      },
      201,
    );
  });

  api.post("/repos/:owner/:repo/runner/lease", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const scope = runnerScopeOf(loaded.claims);
    if (scope.kind === "runner" && scope.capability) {
      // Leasing is the worker's own operation: a capability is already bound to one job
      // and has no business asking for a second (0046).
      return c.json({ message: "A job capability cannot lease another job." }, 403);
    }

    const body = (await readJson(c)) ?? {};
    const runner =
      typeof body.runner === "string" && body.runner
        ? body.runner.slice(0, 80)
        : loaded.claims.login;
    const store = repoStore(loaded.key);

    // Claim time is also the moment to hand back anything whose worker went quiet.
    await reapExpired(store, deps.now(), { publicUrl: deps.publicUrl });

    const job = await leaseJob(store, {
      runner,
      leasedBy: loaded.claims.login,
      now: deps.now(),
    });
    if (!job) return c.body(null, 204);

    // The job's credential (0046): normal token format, same secret, but bound to this
    // job and expiring with its timeout. The worker stops using its own credential for
    // everything the untrusted build can see.
    let capability:
      { token: string; expiresAt: number; ref: string; refProtected: boolean } | undefined;
    if (deps.tokenSecret) {
      const rules = await store.protections.list();
      const refProtected = isProtectedRef(rules, job.ref, loaded.meta.defaultBranch);
      const minted = mintCapability({
        secret: deps.tokenSecret,
        repo: loaded.key,
        sha: job.sha,
        ref: job.ref,
        refProtected,
        pipeline: job.runId,
        pipelineNumber: job.runNumber,
        job: job.id,
        jobName: job.name,
        login: loaded.claims.login,
        now: deps.now(),
        // Never outlive the job's own timeout, never be so short that a long job loses
        // it mid-step.
        lifetimeSeconds: Math.min(
          CAPABILITY_MAX_LIFETIME_SECONDS,
          Math.max(CAPABILITY_LIFETIME_SECONDS, job.timeoutSeconds + 60),
        ),
      });
      capability = {
        token: minted.token,
        expiresAt: minted.expiresAt,
        ref: job.ref,
        refProtected,
      };
    }

    return sendJson(c, {
      job: jobJson(deps, job, true),
      lease_seconds: LEASE_SECONDS,
      /** A token the workspace checkout can use; the worker's own credential. */
      checkout: {
        url: `${deps.publicUrl}/${loaded.key}.git`,
        sha: job.sha,
        ref: job.ref,
      },
      ...(capability
        ? {
            capability: {
              token: capability.token,
              expires_at: iso(capability.expiresAt),
              job_id: job.id,
              ref: capability.ref,
              ref_protected: capability.refProtected,
            },
          }
        : {}),
    });
  });
}
