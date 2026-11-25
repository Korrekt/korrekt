import {
  apiError,
  auditRequest,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type LoadedRepo,
} from "../helpers";
import { loadPipelineAt } from "../../../ci/source";
import { createRun } from "../../../ci/queue";
import { runJson } from "./shared";

/**
 * Queues a run of the pipeline committed at `ref`. `.korrekt/ci.yml` is read from that
 * commit, so a run always describes the pipeline that arrived with the code it tests.
 * Both entry points — the API's manual run and `gh workflow run` — land here.
 */
export async function queueRun(
  c: ApiContext,
  deps: ApiDeps,
  loaded: LoadedRepo,
  ref: string,
  event: "push" | "pull_request" | "workflow_dispatch",
): Promise<Response> {
  const repoStore = (key: string) => deps.store.repo(key);
  const refs = await deps.enroute.listRefs(loaded.key);
  const sha =
    refs.refs.find((candidate) => candidate.name === ref)?.objectId ??
    (ref === loaded.meta.defaultBranch || ref === `refs/heads/${loaded.meta.defaultBranch}`
      ? refs.refs.find((candidate) => candidate.name === refs.defaultBranch)?.objectId
      : undefined);
  if (!sha) return unprocessable(c, `No ref ${ref} in this repository.`);

  const found = await loadPipelineAt(deps, loaded.key, sha);
  if (found.kind === "unreadable") {
    return apiError(c, 500, "The pipeline could not be read from the repository.");
  }
  if (found.kind === "missing") {
    return unprocessable(c, "This commit has no .korrekt/ci.yml, so there is no pipeline to run.");
  }
  if (found.kind === "invalid") {
    return c.json({ message: "The pipeline is not valid.", errors: found.errors }, 422);
  }

  const run = await createRun(repoStore(loaded.key), {
    repo: loaded.key,
    sha,
    ref,
    event,
    pipeline: found.pipeline,
    createdBy: loaded.claims.login,
    now: deps.now(),
  });

  await auditRequest(c, deps, {
    action: "run.create",
    claims: loaded.claims,
    scope: loaded.key,
    target: `${loaded.key}#${run.number}`,
    detail: { sha, jobs: run.jobCount, event },
  });
  return sendJson(c, runJson(deps, run), 201);
}
