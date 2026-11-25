import type { Hono } from "hono";

import { combinedStatus } from "../../../policy/checks";
import {
  loadRepo,
  repositoryJson,
  resolveRef,
  sendJson,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { checkRunJson, checkSuiteJson, runsFor, statusJson, suiteByProviderId } from "./checks";

export function registerCheckReadRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── checks and statuses ────────────────────────────────────────────────
  // These report the check runs a pipeline's jobs produced (D41); a commit nobody built
  // answers an empty list, never a 404, so `gh pr checks` and editor status views work on
  // a repository that has no CI configured.
  /** The commit a `/commits/:ref/...` route is about: a sha, a branch or a tag. */
  const commitShaFor = async (c: Parameters<typeof loadRepo>[0], key: string) => {
    const requested = c.req.param("ref") ?? "";
    const resolved = await resolveRef(deps, key, requested).catch(() => undefined);
    return resolved?.sha ?? requested;
  };

  api.get("/repos/:owner/:repo/commits/:ref/check-runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const runs = await runsFor(deps.store.repo(loaded.key), sha);

    const filter = c.req.query("check_name");
    const matching = filter ? runs.filter((run) => run.name === filter) : runs;
    return sendJson(c, {
      total_count: matching.length,
      check_runs: matching.map((run) => checkRunJson(deps, loaded.key, run)),
    });
  });

  /**
   * The suites that exist for a commit, built from the same runs `check-runs` lists. A
   * commit nobody reported on has no suite, which is an empty list rather than a fabricated
   * one; `total_count` is the length of what is returned, always.
   */
  api.get("/repos/:owner/:repo/commits/:ref/check-suites", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const runs = await runsFor(deps.store.repo(loaded.key), sha);
    const suites =
      runs.length === 0
        ? []
        : [
            checkSuiteJson(
              deps,
              loaded.key,
              sha,
              await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
              runs,
            ),
          ];
    return sendJson(c, { total_count: suites.length, check_suites: suites });
  });

  // The two URLs a suite document advertises. Without them the suite would point at
  // itself and 404, which is exactly the kind of advertised lie this module avoids.
  api.get("/repos/:owner/:repo/check-suites/:suite_id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const found = await suiteByProviderId(
      deps.store.repo(loaded.key),
      loaded.key,
      c.req.param("suite_id") ?? "",
    );
    if (!found) return c.json({ message: "Not Found" }, 404);

    return sendJson(
      c,
      checkSuiteJson(
        deps,
        loaded.key,
        found.sha,
        await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
        found.runs,
      ),
    );
  });

  api.get("/repos/:owner/:repo/check-suites/:suite_id/check-runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const found = await suiteByProviderId(
      deps.store.repo(loaded.key),
      loaded.key,
      c.req.param("suite_id") ?? "",
    );
    if (!found) return c.json({ message: "Not Found" }, 404);

    return sendJson(c, {
      total_count: found.runs.length,
      check_runs: found.runs.map((run) => checkRunJson(deps, loaded.key, run)),
    });
  });

  api.get("/repos/:owner/:repo/commits/:ref/status", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const combined = await combinedStatus(deps.store.repo(loaded.key), sha);
    return sendJson(c, {
      ...combined,
      sha,
      repository: await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
    });
  });

  api.get("/repos/:owner/:repo/commits/:ref/statuses", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const sha = await commitShaFor(c, loaded.key);
    const statuses = (await deps.store.repo(loaded.key).statuses.list())
      .filter((status) => status.sha === sha)
      .sort((left, right) => right.createdAt - left.createdAt);
    return sendJson(
      c,
      await Promise.all(statuses.map((status) => statusJson(deps, loaded.key, status))),
    );
  });
}
