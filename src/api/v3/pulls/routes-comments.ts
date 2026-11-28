import type { Hono } from "hono";

import type { ReviewCommentRecord, RepoStore } from "../../../store/types";
import {
  actorFromClaims,
  loadRepo,
  numericId,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { findPull, pullNumber, readJson } from "./shared";
import {
  announceReviewComment,
  mutateComment,
  newReviewComment,
  rangeRefusal,
} from "./thread-writes";
import { reviewCommentJson, threadOf } from "./threads";

/**
 * Line comments and their threads (0100, 0101).
 *
 * A comment names a path and a line (or a range); a comment that answers another names its
 * thread's root in `in_reply_to`; a thread is resolved by patching any comment in it, and
 * the write lands on the root. The write half lives in `thread-writes.ts`, because the
 * GraphQL subset answers the same mutations and the two must not drift (0100).
 */
/** The pull's comments, filtered once; every route here asks the same question. */
async function commentsOf(repo: RepoStore, number: number) {
  return (await repo.reviewComments.list()).filter((comment) => comment.pullNumber === number);
}

export function registerPullCommentRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const items = (await commentsOf(deps.store.repo(loaded.key), number)).sort(
      (left, right) => left.createdAt - right.createdAt,
    );
    return sendJson(
      c,
      await Promise.all(items.map((comment) => reviewCommentJson(deps, loaded.key, comment))),
    );
  });

  api.get("/repos/:owner/:repo/pulls/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const wanted = Number(c.req.param("comment"));
    const found = (await deps.store.repo(loaded.key).reviewComments.list()).find(
      (candidate) => numericId(candidate.id) === wanted,
    );
    if (!found) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await reviewCommentJson(deps, loaded.key, found));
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

    // A reply names the thread it joins. A reply to a reply joins the same thread: one
    // level, so the conversation stays a set and "is this resolved" stays one field (0100).
    let parent: ReviewCommentRecord | undefined;
    if (body.in_reply_to !== undefined && body.in_reply_to !== null) {
      const wanted = Number(body.in_reply_to);
      parent = (await commentsOf(repo, number)).find(
        (candidate) => numericId(candidate.id) === wanted,
      );
      if (!parent) return unprocessable(c, "in_reply_to names no comment on this pull.");
    }

    // A range is inclusive and ordered: a start after its end is a typo, not a span (0101).
    const start = typeof body.start_line === "number" ? body.start_line : undefined;
    const end = typeof body.line === "number" ? body.line : undefined;
    const refused = rangeRefusal(start, end);
    if (refused) return unprocessable(c, refused);

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const comment = newReviewComment({
      pullNumber: number,
      author: actor,
      path: body.path,
      ...(end !== undefined ? { line: end } : {}),
      ...(body.side === "LEFT" || body.side === "RIGHT" ? { side: body.side } : {}),
      ...(start !== undefined ? { startLine: start } : {}),
      ...(body.start_side === "LEFT" || body.start_side === "RIGHT"
        ? { startSide: body.start_side }
        : {}),
      ...(parent ? { parent } : {}),
      body: body.body,
      now: deps.now(),
    });
    await repo.reviewComments.put(comment, 0);
    await announceReviewComment(
      deps,
      loaded.key,
      pull,
      actor.login,
      parent?.author.login,
      comment.body,
    );
    return sendJson(c, await reviewCommentJson(deps, loaded.key, comment), 201);
  });

  /**
   * Resolving a thread (0100).
   *
   * Any comment in the thread may be the one named: a client holding the reply's id is
   * resolving the conversation, not that row, so the write lands on the root. `resolved` is
   * GitHub's own word; this is the REST route Korrekt adds for it, because GitHub answers
   * resolution only through GraphQL. The write is audited in the same transaction (0013).
   */
  api.patch("/repos/:owner/:repo/pulls/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    if (!body || typeof body.resolved !== "boolean") {
      return unprocessable(c, "resolved is required, and it is true or false.");
    }

    const repo = deps.store.repo(loaded.key);
    const wanted = Number(c.req.param("comment"));
    const named = (await repo.reviewComments.list()).find(
      (candidate) => numericId(candidate.id) === wanted,
    );
    if (!named) return c.json({ message: "Not Found" }, 404);
    const root = threadOf(await commentsOf(repo, named.pullNumber), named.id);
    if (!root) return c.json({ message: "Not Found" }, 404);

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const updated = await mutateComment(
      deps,
      loaded.claims,
      (name) => c.req.header(name),
      loaded.key,
      repo,
      root.id,
      (current) => {
        if (!body.resolved) {
          const { resolvedAt: _at, resolvedBy: _by, ...rest } = current;
          return rest;
        }
        return { ...current, resolvedAt: deps.now(), resolvedBy: actor };
      },
    );
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await reviewCommentJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/pulls/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const wanted = Number(c.req.param("comment"));
    const repo = deps.store.repo(loaded.key);
    const comment = (await repo.reviewComments.list()).find(
      (candidate) => numericId(candidate.id) === wanted,
    );
    if (!comment) return c.json({ message: "Not Found" }, 404);
    await repo.reviewComments.delete(comment.id, comment.version);
    return c.body(null, 204);
  });
}
