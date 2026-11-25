import type { Hono } from "hono";

import {
  actorFromClaims,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { mergeability } from "./gate";
import { mergePullRequest } from "./merge";
import { findPull, pullNumber, readJson } from "./shared";

export function registerPullMergeRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls/:number/merge", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    const status = await mergeability(deps, loaded.key, repo, pull);

    return sendJson(c, {
      mergeable: status.mergeable,
      mergeable_state: status.state,
      merged: pull.state === "merged",
      message: status.message,
      requirements: status.requirements,
      review_decision: status.reviewDecision,
    });
  });

  api.put("/repos/:owner/:repo/pulls/:number/merge", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    if (pull.state !== "open") {
      return c.json({ message: "Pull request is not open" }, 405);
    }

    const method = typeof body.merge_method === "string" ? body.merge_method : "squash";
    if (method !== "squash") {
      return unprocessable(
        c,
        "Korrekt supports squash merges only; true merge commits and rebase are not available.",
      );
    }
    if (typeof body.sha === "string" && body.sha !== pull.headSha) {
      return c.json({ message: "Head branch was modified. Review and try again." }, 409);
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const outcome = await mergePullRequest(deps, loaded.key, pull, actor, {
      ...(typeof body.commit_title === "string" ? { commitTitle: body.commit_title } : {}),
      ...(typeof body.commit_message === "string" ? { commitMessage: body.commit_message } : {}),
    });
    if (!outcome.ok) {
      return c.json({ message: outcome.message }, outcome.status as never);
    }
    return sendJson(c, {
      sha: outcome.commitId,
      merged: true,
      message: "Pull Request successfully merged",
    });
  });
}
