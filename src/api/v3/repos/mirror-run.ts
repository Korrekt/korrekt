import type { Hono } from "hono";

import {
  apiError,
  auditRequest,
  UPSTREAM_UNAVAILABLE,
  loadRepo,
  sendJson,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { mirrorJson, mirrorOf, runMirror } from "../mirror";
import { mirrorDepsOf } from "./mirror-shared";

export function registerRepositoryMirrorRuns(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const mirrorDeps = mirrorDepsOf(deps);

  api.post("/repos/:owner/:repo/mirror/fetch", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const mirror = loaded.meta.mirror;
    if (!mirror) {
      return apiError(c, 409, "This repository is not mirrored, so there is nothing to fetch.");
    }
    if ((mirror.direction ?? "pull") === "push") {
      return apiError(
        c,
        409,
        "This is a push mirror; it sends its refs to the upstream rather than fetching.",
      );
    }

    const outcome = await runMirror(mirrorDeps, loaded.key);

    await auditRequest(c, deps, {
      action: "mirror.fetch",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: {
        upstream: mirror.upstream,
        status: outcome.status,
        changed: outcome.changes.length,
        rejected: outcome.rejected.length,
      },
    });

    if (outcome.status === "busy") {
      return apiError(
        c,
        409,
        `A fetch from ${mirror.upstream} is already running for this repository.`,
      );
    }
    if (outcome.status === "failed") {
      // The failure is on the record too; the status is so a client that ran this on purpose
      // does not have to parse the body to learn it failed.
      return apiError(
        c,
        UPSTREAM_UNAVAILABLE,
        `The fetch from ${mirror.upstream} failed: ${outcome.error ?? "unknown reason"}`,
        { mirror: mirrorJson(loaded.key, (await mirrorOf(deps.store, loaded.key)) ?? mirror) },
      );
    }

    const state = (await mirrorOf(deps.store, loaded.key)) ?? mirror;
    return sendJson(c, {
      ...mirrorJson(loaded.key, state),
      outcome: {
        status: outcome.status,
        changed: outcome.changes,
        rejected: outcome.rejected,
        // Present only when the fetch had to point the repository at the upstream's
        // default branch; a client watching a new mirror wants to know (D44).
        ...(outcome.defaultBranch ? { default_branch: outcome.defaultBranch } : {}),
      },
    });
  });

  api.post("/repos/:owner/:repo/mirror/push", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const mirror = loaded.meta.mirror;
    if (!mirror) {
      return apiError(c, 409, "This repository is not mirrored, so there is nothing to push.");
    }
    if ((mirror.direction ?? "pull") !== "push") {
      return apiError(c, 409, "This is a pull mirror; it never writes to its upstream.");
    }

    const outcome = await runMirror(mirrorDeps, loaded.key);

    await auditRequest(c, deps, {
      action: "mirror.push",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: {
        upstream: mirror.upstream,
        status: outcome.status,
        changed: outcome.changes.length,
        rejected: outcome.rejected.length,
        force: mirror.force === true,
      },
    });

    if (outcome.status === "busy") {
      return apiError(
        c,
        409,
        `A push to ${mirror.upstream} is already running for this repository.`,
      );
    }
    if (outcome.status === "failed") {
      return apiError(
        c,
        UPSTREAM_UNAVAILABLE,
        `The push to ${mirror.upstream} failed: ${outcome.error ?? "unknown reason"}`,
        { mirror: mirrorJson(loaded.key, (await mirrorOf(deps.store, loaded.key)) ?? mirror) },
      );
    }

    const state = (await mirrorOf(deps.store, loaded.key)) ?? mirror;
    return sendJson(c, {
      ...mirrorJson(loaded.key, state),
      outcome: {
        status: outcome.status,
        changed: outcome.changes,
        rejected: outcome.rejected,
      },
    });
  });
}
