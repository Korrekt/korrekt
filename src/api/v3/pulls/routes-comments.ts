import type { Hono } from "hono";

import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import { ConflictError } from "../../../store/jsonl";
import type { ReviewCommentRecord, RepoStore } from "../../../store/types";
import {
  actorFromClaims,
  htmlUrl,
  loadRepo,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
  type MutationAudit,
} from "../helpers";
import { findPull, pullNumber, readJson } from "./shared";
import { reviewCommentJson, threadOf, threadRoot } from "./threads";

/**
 * Line comments and their threads (0100, 0101).
 *
 * A comment names a path and a line (or a range); a comment that answers another names its
 * thread's root in `in_reply_to`; a thread is resolved by patching any comment in it, and
 * the write lands on the root. The compare-and-set retry is repeated here rather than
 * reused from the issue-comment helper because these records live in the pull's bucket and
 * carry their own audit action.
 */
async function mutateComment(
  c: ApiContext,
  deps: ApiDeps,
  key: string,
  repo: RepoStore,
  id: string,
  change: (comment: ReviewCommentRecord) => ReviewCommentRecord,
): Promise<ReviewCommentRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.reviewComments.get(id);
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1 };
    const audit: MutationAudit = {
      action: "review.thread",
      scope: key,
      target: `${key}#${current.pullNumber}`,
      detail: { comment: numericId(current.id), resolved: next.resolvedAt !== undefined },
    };
    try {
      return await putWithAudit(c, deps, repo.reviewComments, next, current.version, audit);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`review comment ${id} kept changing`);
}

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
    if (start !== undefined && end === undefined) {
      return unprocessable(c, "start_line needs a line to end the range.");
    }
    if (start !== undefined && end !== undefined && start > end) {
      return unprocessable(c, "start_line cannot come after line.");
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const comment: ReviewCommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: number,
      author: actor,
      // A reply sits where its thread sits: the anchor is the conversation's.
      path: parent ? parent.path : body.path,
      ...(typeof body.line === "number" ? { line: body.line } : {}),
      ...(body.side === "LEFT" || body.side === "RIGHT" ? { side: body.side } : {}),
      ...(start !== undefined ? { startLine: start } : {}),
      ...(body.start_side === "LEFT" || body.start_side === "RIGHT"
        ? { startSide: body.start_side }
        : {}),
      ...(parent ? { inReplyTo: threadRoot(parent) } : {}),
      body: body.body,
      createdAt: deps.now(),
    };
    await repo.reviewComments.put(comment, 0);
    // The pull's own people are told, as an issue's are: the author, whoever was asked to
    // review, and — for a reply — the person whose comment opened the thread (0022). A
    // reviewer who never hears back is a reviewer who stops reviewing.
    await notify(deps, {
      logins: [pull.author.login, ...(pull.requestedReviewers ?? []), parent?.author.login],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      reason: "comment",
      title: pull.title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });
    await notifyMentions(deps, {
      text: comment.body,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      title: pull.title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });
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
    const updated = await mutateComment(c, deps, loaded.key, repo, root.id, (current) => {
      if (!body.resolved) {
        const { resolvedAt: _at, resolvedBy: _by, ...rest } = current;
        return rest;
      }
      return { ...current, resolvedAt: deps.now(), resolvedBy: actor };
    });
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
