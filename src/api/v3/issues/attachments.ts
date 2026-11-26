import type { Hono } from "hono";
import { unlinkSync } from "node:fs";

import { config } from "../../../config";
import { log } from "../../../lib/logger";
import { attachmentKey } from "../../../store/objects";
import type { IssueAttachment, IssueRecord } from "../../../store/types";
import {
  apiUrl,
  htmlUrl,
  iso,
  loadRepo,
  nodeId,
  numericId,
  sendJson,
  unprocessable,
  userJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
  type LoadedRepo,
} from "../helpers";
import {
  contentDisposition,
  maxAssetMiB,
  receiveToFile,
  safeName,
  uploadDir,
} from "../releases/shared";
import { mutateIssue, numberParam } from "./shared";

/** A filesystem name is arbitrary; the object key and the ledger are not (0095). */
const MAX_ATTACHMENT_NAME = 200;

/**
 * Files on an issue (0095).
 *
 * The bytes are objects (0024) and the ledger is a list on the issue record, exactly as a
 * release asset is a list on its release. GitHub has no documented endpoint for these —
 * its attachments are uploaded through a separate service — so the routes are named here
 * and the JSON follows the release asset's shape, which is the one clients already parse.
 */
async function attachmentJson(
  deps: ApiDeps,
  key: string,
  number: number,
  attachment: IssueAttachment,
) {
  const id = numericId(attachment.id);
  return {
    id,
    node_id: nodeId("IssueAttachment", attachment.id),
    name: attachment.name,
    size: attachment.size,
    content_type: attachment.contentType,
    url: apiUrl(deps, `/repos/${key}/issues/${number}/attachments/${id}`),
    browser_download_url: htmlUrl(deps, `/${key}/issues/${number}/attachments/${id}`),
    created_at: iso(attachment.createdAt),
    // Awaited: a Promise here serialises as `{}`, which a client reads as a broken user.
    uploader: attachment.uploader ? await userJson(deps, attachment.uploader) : null,
  };
}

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

export function registerIssueAttachmentRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/issues/:number/attachments", async (c) => {
    const found = await subject(c, deps, "write");
    if (found instanceof Response) return found;
    const { loaded, number, repo } = found;

    const name = safeName(c.req.query("name") ?? "");
    if (!name) return unprocessable(c, "The name query parameter is required.");
    if (name.length > MAX_ATTACHMENT_NAME) {
      return unprocessable(
        c,
        `An attachment name may be at most ${MAX_ATTACHMENT_NAME} characters.`,
      );
    }

    // A declared length is not the length that arrives, so it is only a cheap early
    // refusal; the size that matters is measured after the body has been streamed (0095).
    const declared = Number(c.req.header("content-length") ?? "");
    if (Number.isFinite(declared) && declared > config.maxAssetBytes) {
      return unprocessable(c, `An attachment may be at most ${maxAssetMiB()} MiB.`);
    }

    const bytes = await receiveToFile(c.req.raw.body, uploadDir(deps));
    try {
      if (bytes.size === 0) return unprocessable(c, "The attachment is empty.");
      if (bytes.size > config.maxAssetBytes) {
        return unprocessable(c, `An attachment may be at most ${maxAssetMiB()} MiB.`);
      }

      const id = crypto.randomUUID();
      const key = attachmentKey(loaded.key, number, id, name);
      const contentType = c.req.header("content-type") ?? "application/octet-stream";
      const attachment: IssueAttachment = {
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
      return sendJson(c, await attachmentJson(deps, loaded.key, number, attachment), 201);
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
          attachmentJson(deps, loaded.key, number, attachment),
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

    // Streamed through the app, never presigned: a URL that outlives this answer would
    // outlive the access that was checked to produce it (0024).
    const stored = await repo.objects.get(attachment.key);
    if (!stored) return c.json({ message: "Not Found" }, 404);
    return new Response(stored.body, {
      headers: {
        "content-type": attachment.contentType,
        "content-disposition": contentDisposition(attachment.name),
        ...(stored.size !== undefined ? { "content-length": String(stored.size) } : {}),
      },
    });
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

    // The row went first: if this fails, the repository has bytes nothing names, which is
    // a leak the log records. Deleting first would leave a row whose download is broken.
    try {
      await repo.objects.delete(attachment.key);
    } catch (error) {
      log.warn("an attachment object outlived its row", { key: attachment.key, error });
    }
    return c.body(null, 204);
  });
}
