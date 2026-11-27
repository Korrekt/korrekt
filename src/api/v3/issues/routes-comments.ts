import type { Hono } from "hono";

import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import { commentPayload, issuePayload } from "../../../webhooks/payloads";
import type { CommentRecord } from "../../../store/types";
import {
  actorFromClaims,
  htmlUrl,
  loadRepo,
  paginate,
  pagination,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { commentJson, findComment } from "./comments";
import { dropFiles } from "./files";
import { numberParam, readJson } from "./shared";

export function registerIssueCommentRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/issues/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    if (!Number.isInteger(id)) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const comment = await findComment(repo, id);
    if (!comment) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await commentJson(deps, loaded.key, comment, repo));
  });

  api.patch("/repos/:owner/:repo/issues/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const body = await readJson(c);
    if (!Number.isInteger(id) || !body || typeof body.body !== "string") {
      return unprocessable(c, "body is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const comment = await findComment(repo, id);
    if (!comment) return c.json({ message: "Not Found" }, 404);

    const updated: CommentRecord = {
      ...comment,
      body: body.body,
      updatedAt: deps.now(),
      version: comment.version + 1,
    };
    await repo.comments.put(updated, comment.version);
    return sendJson(c, await commentJson(deps, loaded.key, updated, repo));
  });

  api.delete("/repos/:owner/:repo/issues/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const repo = deps.store.repo(loaded.key);
    const comment = await findComment(repo, id);
    if (!comment) return c.json({ message: "Not Found" }, 404);
    await repo.comments.delete(comment.id, comment.version);
    // The ledger went with the row, so the bytes it named go too: a deleted comment must
    // not leave a file nothing can reach (0099).
    await dropFiles(repo.objects, comment.attachments);
    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/issues/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const items = (await repo.comments.list())
      .filter((comment) => comment.subjectType === "issue" && comment.subjectNumber === number)
      .sort((left, right) => left.createdAt - right.createdAt);

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(
        paginate(items, page).map((comment) => commentJson(deps, loaded.key, comment, repo)),
      ),
    );
  });

  api.post("/repos/:owner/:repo/issues/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    if (!body || typeof body.body !== "string" || body.body.trim() === "") {
      return unprocessable(c, "body is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const issue = await repo.issues.get(String(number));
    if (!issue) return c.json({ message: "Not Found" }, 404);

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    const comment: CommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      subjectType: "issue",
      subjectNumber: number,
      author: actor,
      body: body.body,
      createdAt: now,
      updatedAt: now,
    };
    await repo.comments.put(comment, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "issue_comment",
      action: "created",
      actor,
      data: { issue: issuePayload(issue), comment: commentPayload(comment) },
    });

    await notify(deps, {
      logins: [issue.author.login, ...issue.assignees],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "comment",
      title: issue.title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });
    await notifyMentions(deps, {
      text: comment.body,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      title: issue.title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });

    return sendJson(c, await commentJson(deps, loaded.key, comment, repo), 201);
  });
}
