import type { Hono } from "hono";

import { EnrouteError } from "../../../enroute/grpc/status";
import { apiError, loadRepo, sendJson, unprocessable, type ApiDeps, type ApiEnv } from "../helpers";
import { isValidRefName, refJson } from "./refs";
import { readJson, restAfterRepoPath } from "./shared";

export function registerGitRefRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── refs ────────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/git/refs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const { refs } = await deps.enroute.listRefs(loaded.key);
    return sendJson(
      c,
      refs.map((ref) => refJson(deps, loaded.key, ref)),
    );
  });

  const refHandler = async (c: Parameters<typeof loadRepo>[0]) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const suffix = c.req.path.includes("/git/ref/")
      ? restAfterRepoPath(c, "/git/ref")
      : restAfterRepoPath(c, "/git/refs");
    const { refs } = await deps.enroute.listRefs(loaded.key);
    const matches = suffix ? refs.filter((ref) => ref.name === `refs/${suffix}`) : refs;
    const prefixed = suffix
      ? matches.length > 0
        ? matches
        : refs.filter((ref) => ref.name.startsWith(`refs/${suffix}/`))
      : matches;

    if (suffix && prefixed.length === 0) {
      return c.json({ message: "Not Found" }, 404);
    }

    const answer = prefixed.map((ref) => refJson(deps, loaded.key, ref));
    return sendJson(c, suffix && answer.length === 1 ? answer[0] : answer);
  };

  /**
   * Creating a ref is how `gh issue develop` starts a branch, and how any script makes one
   * without a working copy. Enroute refuses the same things a push would — a missing
   * object, a funny name, a branch that already exists — and those refusals are passed
   * through rather than translated, because they are the useful part of the answer.
   */
  api.post("/repos/:owner/:repo/git/refs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const requested = typeof body.ref === "string" ? body.ref.trim() : "";
    const sha = typeof body.sha === "string" ? body.sha.trim() : "";
    if (!requested || !sha) return unprocessable(c, "ref and sha are required.");

    const refname = requested.startsWith("refs/") ? requested : `refs/heads/${requested}`;
    if (!isValidRefName(refname)) {
      return unprocessable(c, "That ref name is not valid.");
    }

    let outcome;
    try {
      [outcome] = await deps.enroute.updateRefs(loaded.key, [{ refname, newObjectId: sha }]);
    } catch (error) {
      if (error instanceof EnrouteError) {
        return apiError(c, 422, `Enroute refused the ref: ${error.message}`);
      }
      throw error;
    }
    if (outcome?.rejection) {
      // 422 for a bad name, 409 for "it already exists": gh surfaces the reason either way.
      const status = outcome.rejection.reason === "REASON_ALREADY_EXISTS" ? 409 : 422;
      return apiError(c, status, outcome.rejection.message || outcome.rejection.reason);
    }

    return sendJson(c, refJson(deps, loaded.key, { name: refname, objectId: sha }), 201);
  });

  /**
   * Deleting a branch or tag. An update with no new object id is Enroute's delete, and
   * `UpdateRefs` is where D11 keeps deletions: a merge may never travel this route.
   *
   * Protection is checked here because `UpdateRefs` runs no `pre_receive`; without it the
   * settings page would promise to block deletions the API then performs anyway. The
   * default branch is left to Enroute's `REASON_DELETE_CURRENT`, which is a property of
   * the repository rather than of a rule list.
   */
  api.delete("/repos/:owner/:repo/git/refs/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const refname = `refs/${restAfterRepoPath(c, "/git/refs")}`;
    if (!isValidRefName(refname)) {
      return unprocessable(c, "That ref name is not valid.");
    }

    const protections = await deps.store.repo(loaded.key).protections.list();
    const rule = protections.find((candidate) =>
      candidate.pattern.endsWith("*")
        ? refname.startsWith(candidate.pattern.slice(0, -1))
        : candidate.pattern === refname,
    );
    if (rule?.blockDelete) {
      return apiError(c, 422, `${refname} is protected: deletions are blocked.`);
    }

    // A delete has to name the commit it expects to find: `RefUpdate` treats an unset
    // `newObjectId` as a delete and refuses one without `oldObjectId`, exactly as a push
    // refuses to move a ref it has not seen.
    let current: string | undefined;
    try {
      const refs = await deps.enroute.listRefs(loaded.key, [refname]);
      current = refs.refs.find((candidate) => candidate.name === refname)?.objectId;
    } catch (error) {
      if (error instanceof EnrouteError) {
        return apiError(c, 502, `The forge could not be reached: ${error.message}`);
      }
      throw error;
    }
    if (!current) return c.json({ message: "Not Found" }, 404);

    let outcome;
    try {
      [outcome] = await deps.enroute.updateRefs(loaded.key, [{ refname, oldObjectId: current }]);
    } catch (error) {
      if (error instanceof EnrouteError) {
        return apiError(c, 422, `Enroute refused the deletion: ${error.message}`);
      }
      throw error;
    }
    if (outcome?.rejection) {
      return apiError(c, 422, outcome.rejection.message || outcome.rejection.reason);
    }

    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/git/refs/*", refHandler);
  api.get("/repos/:owner/:repo/git/ref/*", refHandler);
}
