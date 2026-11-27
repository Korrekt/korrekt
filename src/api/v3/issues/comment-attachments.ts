import type { Hono } from "hono";
import { unlinkSync } from "node:fs";

import { commentAttachmentKey } from "../../../store/objects";
import type { Attachment, CommentRecord } from "../../../store/types";
import {
  loadRepo,
  numericId,
  sendJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
  type LoadedRepo,
} from "../helpers";
import { dropFiles, fileJson, receiveAttachment, sendAttachment } from "./files";
import { findComment } from "./comments";
import { mutateComment } from "./shared";

/**
 * Files on a comment (0099).
 *
 * A comment is a record, so it carries the same ledger an issue does (0095) — a list on the
 * record, not a second collection. The comment id names the object's prefix, so the same
 * routes serve a comment on an issue and one on a pull. What is refused: a file on a
 * review comment, which is a different record with a different lifetime.
 */
const fileUrls = (key: string, comment: CommentRecord, attachment: Attachment) => {
  const commentId = numericId(comment.id);
  const id = numericId(attachment.id);
  return {
    api: `/repos/${key}/issues/comments/${commentId}/attachments/${id}`,
    html: `/${key}/issues/comments/${commentId}/attachments/${id}`,
  };
};

async function subject(c: ApiContext, deps: ApiDeps, access: "read" | "write") {
  const loaded: LoadedRepo | Response = await loadRepo(c, deps, access);
  if (loaded instanceof Response) return loaded;
  const repo = deps.store.repo(loaded.key);
  const wanted = Number(c.req.param("comment"));
  const comment = Number.isInteger(wanted) ? await findComment(repo, wanted) : undefined;
  if (!comment) return Response.json({ message: "Not Found" }, { status: 404 });
  return { loaded, repo, comment };
}

export function registerCommentAttachmentRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/issues/comments/:comment/attachments", async (c) => {
    const found = await subject(c, deps, "write");
    if (found instanceof Response) return found;
    const { loaded, repo, comment } = found;

    const received = await receiveAttachment(c, deps);
    if (!received.ok) return received.response;
    const { name, contentType, bytes } = received;
    try {
      const id = crypto.randomUUID();
      const key = commentAttachmentKey(loaded.key, comment.id, id, name);
      const attachment: Attachment = {
        id,
        name,
        size: bytes.size,
        contentType,
        key,
        uploader: c.get("claims").login,
        createdAt: deps.now(),
      };
      await repo.objects.putFile(key, bytes.path, contentType);

      let updated: CommentRecord | undefined;
      try {
        updated = await mutateComment(
          repo,
          comment.id,
          (current) => ({
            ...current,
            attachments: [...(current.attachments ?? []), attachment],
          }),
          {
            c,
            deps,
            audit: () => ({
              action: "comment.attachment",
              scope: loaded.key,
              target: `${loaded.key}#${comment.subjectNumber}`,
              detail: {
                comment: numericId(comment.id),
                attachment: name,
                size: bytes.size,
                added: true,
              },
            }),
          },
        );
      } catch (error) {
        // The row is the ledger: bytes nothing names are unreachable (0095).
        await repo.objects.delete(key).catch(() => undefined);
        throw error;
      }
      if (!updated) {
        await repo.objects.delete(key);
        return c.json({ message: "Not Found" }, 404);
      }
      return sendJson(
        c,
        await fileJson(deps, attachment, fileUrls(loaded.key, comment, attachment)),
        201,
      );
    } finally {
      unlinkSync(bytes.path);
    }
  });

  api.get("/repos/:owner/:repo/issues/comments/:comment/attachments", async (c) => {
    const found = await subject(c, deps, "read");
    if (found instanceof Response) return found;
    const { loaded, comment } = found;
    return sendJson(c, await listJson(deps, loaded.key, comment));
  });

  api.get("/repos/:owner/:repo/issues/comments/:comment/attachments/:id", async (c) => {
    const found = await subject(c, deps, "read");
    if (found instanceof Response) return found;
    const { repo, comment } = found;
    const attachment = find(comment, Number(c.req.param("id")));
    if (!attachment) return c.json({ message: "Not Found" }, 404);
    const stored = await repo.objects.get(attachment.key);
    if (!stored) return c.json({ message: "Not Found" }, 404);
    return sendAttachment(attachment, stored);
  });

  api.delete("/repos/:owner/:repo/issues/comments/:comment/attachments/:id", async (c) => {
    const found = await subject(c, deps, "write");
    if (found instanceof Response) return found;
    const { loaded, repo, comment } = found;
    const attachment = find(comment, Number(c.req.param("id")));
    if (!attachment) return c.json({ message: "Not Found" }, 404);

    await mutateComment(
      repo,
      comment.id,
      (current) => ({
        ...current,
        attachments: (current.attachments ?? []).filter((row) => row.id !== attachment.id),
      }),
      {
        c,
        deps,
        audit: () => ({
          action: "comment.attachment",
          scope: loaded.key,
          target: `${loaded.key}#${comment.subjectNumber}`,
          detail: { comment: numericId(comment.id), attachment: attachment.name, added: false },
        }),
      },
    );

    // The row went first, so a failed delete leaks bytes the log records rather than
    // leaving a row whose download is broken (0095).
    await dropFiles(repo.objects, [attachment]);
    return c.body(null, 204);
  });
}

function find(comment: CommentRecord, wanted: number): Attachment | undefined {
  return (comment.attachments ?? []).find((candidate) => numericId(candidate.id) === wanted);
}

/** A comment's ledger, as the comment document and the list route both answer it. */
export async function listJson(deps: ApiDeps, key: string, comment: CommentRecord) {
  return Promise.all(
    (comment.attachments ?? []).map((attachment) =>
      fileJson(deps, attachment, fileUrls(key, comment, attachment)),
    ),
  );
}
