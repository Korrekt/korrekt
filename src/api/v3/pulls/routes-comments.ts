import type { Hono } from "hono";

import type { ReviewCommentRecord } from "../../../store/types";
import {
  actorFromClaims,
  apiUrl,
  htmlUrl,
  iso,
  loadRepo,
  nodeId,
  numericId,
  sendJson,
  unprocessable,
  userJson,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { findPull, pullNumber, readJson } from "./shared";

export function registerPullCommentRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const reviewCommentJson = async (deps: ApiDeps, key: string, comment: ReviewCommentRecord) => ({
    id: numericId(comment.id),
    node_id: nodeId("PullRequestReviewComment", comment.id),
    url: apiUrl(deps, `/repos/${key}/pulls/comments/${numericId(comment.id)}`),
    html_url: htmlUrl(
      deps,
      `/${key}/pull/${comment.pullNumber}#discussion_r${numericId(comment.id)}`,
    ),
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${comment.pullNumber}`),
    user: await userJson(deps, comment.author.login),
    body: comment.body,
    path: comment.path,
    ...(comment.line !== undefined ? { line: comment.line } : {}),
    ...(comment.side ? { side: comment.side } : {}),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.createdAt),
    author_association: "MEMBER",
  });

  api.get("/repos/:owner/:repo/pulls/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const items = (await deps.store.repo(loaded.key).reviewComments.list())
      .filter((comment) => comment.pullNumber === number)
      .sort((left, right) => left.createdAt - right.createdAt);
    return sendJson(
      c,
      await Promise.all(items.map((comment) => reviewCommentJson(deps, loaded.key, comment))),
    );
  });

  api.post("/repos/:owner/:repo/pulls/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body || typeof body.body !== "string" || typeof body.path !== "string") {
      return unprocessable(c, "body and path are required.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const comment: ReviewCommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: number,
      author: actor,
      path: body.path,
      ...(typeof body.line === "number" ? { line: body.line } : {}),
      ...(body.side === "LEFT" || body.side === "RIGHT" ? { side: body.side } : {}),
      body: body.body,
      createdAt: deps.now(),
    };
    await repo.reviewComments.put(comment, 0);
    return sendJson(c, await reviewCommentJson(deps, loaded.key, comment), 201);
  });

  api.delete("/repos/:owner/:repo/pulls/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const repo = deps.store.repo(loaded.key);
    const comment = (await repo.reviewComments.list()).find(
      (candidate) => numericId(candidate.id) === id,
    );
    if (!comment) return c.json({ message: "Not Found" }, 404);
    await repo.reviewComments.delete(comment.id, comment.version);
    return c.body(null, 204);
  });
}
