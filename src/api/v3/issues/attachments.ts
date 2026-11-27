import type { Hono } from "hono";
import { unlinkSync } from "node:fs";

import { attachmentKey } from "../../../store/objects";
import type { Attachment, IssueRecord } from "../../../store/types";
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
import { mutateIssue, numberParam } from "./shared";

/**
 * Files on an issue (0095).
 *
 * The bytes are objects (0024) and the ledger is a list on the issue record, exactly as a
 * release asset is a list on its release. GitHub has no documented endpoint for these —
 * its attachments are uploaded through a separate service — so the routes are named here
 * and the JSON follows the release asset's shape, which is the one clients already parse.
 */
const fileUrls = (key: string, number: number, attachment: Attachment) => ({
  api: `/repos/${key}/issues/${number}/attachments/${numericId(attachment.id)}`,
  html: `/${key}/issues/${number}/attachments/${numericId(attachment.id)}`,
});

/** The issue the route names, or the refusal. */
async function subject(c: ApiContext, deps: ApiDeps, access: "read" | "write") {
  const loaded: LoadedRepo | Response = await loadRepo(c, deps, access);
  if (loaded instanceof Response) return loaded;
  const number = numberParam(c);
  if (!number) return Response.json({ message: "Not Found" }, { status: 404 });
  const repo = deps.store.repo(loaded.key);
  const issue = await repo.issues.get(String(number));
  if (!issue) return Response.json({ message: "Not Found" }, { status: 404 });
  return { loaded, number, repo, issue };
}

export function registerAttachmentRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/issues/:number/attachments", async (c) => {
    const found = await subject(c, deps, "write");
    if (found instanceof Response) return found;
    const { loaded, number, repo } = found;

    const received = await receiveAttachment(c, deps);
    if (!received.ok) return received.response;
    const { name, contentType, bytes } = received;
    try {
      const id = crypto.randomUUID();
      const key = attachmentKey(loaded.key, number, id, name);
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

      let updated: IssueRecord | undefined;
      try {
        updated = await mutateIssue(
          repo,
          number,
          (issue) => ({ ...issue, attachments: [...(issue.attachments ?? []), attachment] }),
          {
            c,
            deps,
            audit: () => ({
              action: "issue.attachment",
              scope: loaded.key,
              target: `${loaded.key}#${number}`,
              detail: { attachment: attachment.name, size: attachment.size, added: true },
            }),
          },
        );
      } catch (error) {
        // The row is the ledger: bytes with nothing naming them are unreachable, so they
        // go with the failed write rather than becoming a silent orphan.
        await repo.objects.delete(key).catch(() => undefined);
        throw error;
      }
      if (!updated) {
        await repo.objects.delete(key);
        return c.json({ message: "Not Found" }, 404);
      }
      return sendJson(
        c,
        await fileJson(deps, attachment, fileUrls(loaded.key, number, attachment)),
        201,
      );
    } finally {
      unlinkSync(bytes.path);
    }
  });

  api.get("/repos/:owner/:repo/issues/:number/attachments", async (c) => {
    const found = await subject(c, deps, "read");
    if (found instanceof Response) return found;
    const { loaded, number, issue } = found;
    return sendJson(
      c,
      await Promise.all(
        (issue.attachments ?? []).map((attachment) =>
          fileJson(deps, attachment, fileUrls(loaded.key, number, attachment)),
        ),
      ),
    );
  });

  api.get("/repos/:owner/:repo/issues/:number/attachments/:id", async (c) => {
    const found = await subject(c, deps, "read");
    if (found instanceof Response) return found;
    const { number, repo, issue } = found;
    const wanted = Number(c.req.param("id"));
    const attachment = (issue.attachments ?? []).find(
      (candidate) => numericId(candidate.id) === wanted,
    );
    if (!attachment) return c.json({ message: "Not Found" }, 404);

    // Streamed through the app, never presigned (0024).
    const stored = await repo.objects.get(attachment.key);
    if (!stored) return c.json({ message: "Not Found" }, 404);
    return sendAttachment(attachment, stored);
  });

  api.delete("/repos/:owner/:repo/issues/:number/attachments/:id", async (c) => {
    const found = await subject(c, deps, "write");
    if (found instanceof Response) return found;
    const { loaded, number, repo, issue } = found;
    const wanted = Number(c.req.param("id"));
    const attachment = (issue.attachments ?? []).find(
      (candidate) => numericId(candidate.id) === wanted,
    );
    if (!attachment) return c.json({ message: "Not Found" }, 404);

    await mutateIssue(
      repo,
      number,
      (current) => ({
        ...current,
        attachments: (current.attachments ?? []).filter((row) => row.id !== attachment.id),
      }),
      {
        c,
        deps,
        audit: () => ({
          action: "issue.attachment",
          scope: loaded.key,
          target: `${loaded.key}#${number}`,
          detail: { attachment: attachment.name, added: false },
        }),
      },
    );

    await dropFiles(repo.objects, [attachment]);
    return c.body(null, 204);
  });
}
