import type { Hono } from "hono";

import { reactionId, reactionsFor, summariseReactions } from "../../store/reactions";
import { REACTION_CONTENTS, type ReactionContent, type ReactionRecord } from "../../store/types";
import {
  actorFromClaims,
  apiError,
  deleteWithAudit,
  forbidden,
  loadRepo,
  nodeId,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  userJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

function isContent(value: unknown): value is ReactionContent {
  return typeof value === "string" && (REACTION_CONTENTS as string[]).includes(value);
}

async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  return c.req
    .json<Record<string, unknown>>()
    .then((value) => (typeof value === "object" && value !== null ? value : undefined))
    .catch(() => undefined);
}

/**
 * Emoji on issues, pulls and comments (0081).
 *
 * GitHub's routes, because that is what `gh api` and editors address. Reacting needs only
 * read access — a reader may react — and removing is restricted to the person whose
 * reaction it is, or an instance administrator. A reaction is a record like any other, so
 * it is audited in the same write.
 */
export function registerReactionRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const reactionJson = async (row: ReactionRecord) => ({
    id: numericId(row.id),
    node_id: nodeId("Reaction", row.id),
    user: await userJson(deps, row.login),
    content: row.content,
    created_at: new Date(row.createdAt * 1000).toISOString(),
  });

  /** One issue or pull, named by the path the caller used. */
  async function subject(
    c: ApiContext,
  ): Promise<
    { ok: true; key: string; number: number; repo: ReturnType<typeof deps.store.repo> } | Response
  > {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const exists =
      (await repo.issues.get(String(number))) !== undefined ||
      (await repo.pulls.get(String(number))) !== undefined;
    if (!exists) return c.json({ message: "Not Found" }, 404);
    return { ok: true, key: loaded.key, number, repo };
  }

  async function add(
    c: ApiContext,
    target: { kind: "issue" | "comment"; subjectNumber: number; commentId?: string },
    key: string,
    repo: ReturnType<typeof deps.store.repo>,
  ): Promise<Response> {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const body = (await readJson(c)) ?? {};
    if (!isContent(body.content)) {
      return unprocessable(c, `content must be one of ${REACTION_CONTENTS.join(", ")}.`);
    }
    const actor = actorFromClaims(claims, deps.publicUrl);
    const id = reactionId(
      target.kind,
      target.subjectNumber,
      actor.login,
      body.content,
      target.commentId,
    );
    const existing = await repo.reactions.get(id);
    if (existing) return sendJson(c, await reactionJson(existing), 200);

    const row: ReactionRecord = {
      id,
      version: 1,
      subjectKind: target.kind,
      subjectNumber: target.subjectNumber,
      ...(target.commentId ? { commentId: target.commentId } : {}),
      login: actor.login,
      content: body.content,
      createdAt: deps.now(),
    };
    await putWithAudit(c, deps, repo.reactions, row, 0, {
      action: "reaction.add",
      scope: key,
      target:
        target.kind === "comment"
          ? `${key}#comment-${target.commentId}`
          : `${key}#${target.subjectNumber}`,
      detail: { content: body.content },
    });
    return sendJson(c, await reactionJson(row), 201);
  }

  async function remove(
    c: ApiContext,
    key: string,
    repo: ReturnType<typeof deps.store.repo>,
  ): Promise<Response> {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const id = Number(c.req.param("reaction_id"));
    const rows = await repo.reactions.list();
    const row = rows.find((candidate) => numericId(candidate.id) === id);
    if (!row) return c.json({ message: "Not Found" }, 404);
    // A reaction is the person's own; an administrator may remove any, which is how a
    // hostile one is cleaned up without editing the database.
    if (row.login !== claims.login && !claims.groups.includes("korrekt:admin")) {
      return forbidden(c, "That reaction is not yours.");
    }
    await deleteWithAudit(c, deps, repo.reactions, row.id, row.version, {
      action: "reaction.remove",
      scope: key,
      target: `${key}#reaction-${id}`,
      detail: { content: row.content, login: row.login },
    });
    return c.body(null, 204);
  }

  api.get("/repos/:owner/:repo/issues/:number/reactions", async (c) => {
    const found = await subject(c);
    if (found instanceof Response) return found;
    const rows = await reactionsFor(found.repo, "issue", found.number);
    return sendJson(c, await Promise.all(rows.map(reactionJson)));
  });

  api.post("/repos/:owner/:repo/issues/:number/reactions", async (c) => {
    const found = await subject(c);
    if (found instanceof Response) return found;
    return add(c, { kind: "issue", subjectNumber: found.number }, found.key, found.repo);
  });

  api.delete("/repos/:owner/:repo/issues/:number/reactions/:reaction_id", async (c) => {
    const found = await subject(c);
    if (found instanceof Response) return found;
    return remove(c, found.key, found.repo);
  });

  /** A comment's reactions; the comment is looked up by its numeric id, as GitHub's is. */
  async function commentSubject(c: ApiContext) {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment_id"));
    const repo = deps.store.repo(loaded.key);
    const comment = (await repo.comments.list()).find((row) => numericId(row.id) === id);
    if (!comment) return c.json({ message: "Not Found" }, 404);
    return { ok: true as const, key: loaded.key, repo, comment };
  }

  api.get("/repos/:owner/:repo/issues/comments/:comment_id/reactions", async (c) => {
    const found = await commentSubject(c);
    if (found instanceof Response) return found;
    const rows = await reactionsFor(
      found.repo,
      "comment",
      found.comment.subjectNumber,
      found.comment.id,
    );
    return sendJson(c, await Promise.all(rows.map(reactionJson)));
  });

  api.post("/repos/:owner/:repo/issues/comments/:comment_id/reactions", async (c) => {
    const found = await commentSubject(c);
    if (found instanceof Response) return found;
    return add(
      c,
      {
        kind: "comment",
        subjectNumber: found.comment.subjectNumber,
        commentId: found.comment.id,
      },
      found.key,
      found.repo,
    );
  });

  api.delete(
    "/repos/:owner/:repo/issues/comments/:comment_id/reactions/:reaction_id",
    async (c) => {
      const found = await commentSubject(c);
      if (!("comment" in found)) return found;
      return remove(c, found.key, found.repo);
    },
  );
}

/** The summary a subject's own JSON carries beside `comments`. */
export { summariseReactions };
