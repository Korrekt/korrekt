import { unlinkSync } from "node:fs";

import { config } from "../../../config";
import { log } from "../../../lib/logger";
import type { ObjectStore, StoredObject } from "../../../store/objects";
import type { Attachment } from "../../../store/types";
import { apiUrl, htmlUrl, iso, nodeId, numericId, unprocessable, userJson } from "../helpers";
import type { ApiContext, ApiDeps } from "../helpers";
import {
  contentDisposition,
  maxAssetMiB,
  receiveToFile,
  safeName,
  uploadDir,
} from "../releases/shared";

/**
 * The parts an upload shares between an issue and a comment (0095, 0099).
 *
 * Both ledgers are the same entry on a different record, so the JSON, the arrival checks,
 * the download and the cleanup are written once. What differs — which record the ledger is
 * on, and the address of its file — stays in the route that owns it.
 */

/** A filesystem name is arbitrary; the object key and the ledger are not (0095). */
export const MAX_ATTACHMENT_NAME = 200;

export type FileUrls = { api: string; html: string };

/** The attachment as a client reads it. GitHub names the same shape on a release asset. */
export async function fileJson(deps: ApiDeps, attachment: Attachment, urls: FileUrls) {
  const id = numericId(attachment.id);
  return {
    id,
    node_id: nodeId("Attachment", attachment.id),
    name: attachment.name,
    size: attachment.size,
    content_type: attachment.contentType,
    url: apiUrl(deps, urls.api),
    browser_download_url: htmlUrl(deps, urls.html),
    created_at: iso(attachment.createdAt),
    // Awaited: a Promise here serialises as `{}`, which a client reads as a broken user.
    uploader: attachment.uploader ? await userJson(deps, attachment.uploader) : null,
  };
}

/**
 * The body of an upload, measured after it arrives (0095).
 *
 * A declared `Content-Length` is only a cheap early refusal: the length that matters is the
 * one the store measured. The refusal names the limit in the unit a person reads.
 */
export async function receiveAttachment(
  c: ApiContext,
  deps: ApiDeps,
): Promise<
  | { ok: true; name: string; contentType: string; bytes: { path: string; size: number } }
  | { ok: false; response: Response }
> {
  const name = safeName(c.req.query("name") ?? "");
  if (!name)
    return { ok: false, response: unprocessable(c, "The name query parameter is required.") };
  if (name.length > MAX_ATTACHMENT_NAME) {
    return {
      ok: false,
      response: unprocessable(
        c,
        `An attachment name may be at most ${MAX_ATTACHMENT_NAME} characters.`,
      ),
    };
  }

  const declared = Number(c.req.header("content-length") ?? "");
  if (Number.isFinite(declared) && declared > config.maxAssetBytes) {
    return {
      ok: false,
      response: unprocessable(c, `An attachment may be at most ${maxAssetMiB()} MiB.`),
    };
  }

  const bytes = await receiveToFile(c.req.raw.body, uploadDir(deps));
  if (bytes.size === 0) {
    unlinkSync(bytes.path);
    return { ok: false, response: unprocessable(c, "The attachment is empty.") };
  }
  if (bytes.size > config.maxAssetBytes) {
    unlinkSync(bytes.path);
    return {
      ok: false,
      response: unprocessable(c, `An attachment may be at most ${maxAssetMiB()} MiB.`),
    };
  }
  return {
    ok: true,
    name,
    contentType: c.req.header("content-type") ?? "application/octet-stream",
    bytes,
  };
}

/** The bytes, streamed through the app — never presigned (0024). */
export function sendAttachment(attachment: Attachment, stored: StoredObject): Response {
  return new Response(stored.body, {
    headers: {
      "content-type": attachment.contentType,
      "content-disposition": contentDisposition(attachment.name),
      ...(stored.size !== undefined ? { "content-length": String(stored.size) } : {}),
    },
  });
}

/**
 * Removes the bytes a record's ledger named, after the row that named them is gone.
 *
 * Best effort on purpose: the row went first, so a failed delete leaks bytes the log
 * records rather than leaving a row whose download is broken. The bucket's prefix delete
 * still cleans a whole repository.
 */
export async function dropFiles(
  objects: ObjectStore,
  attachments: readonly Attachment[] | undefined,
): Promise<void> {
  for (const attachment of attachments ?? []) {
    try {
      await objects.delete(attachment.key);
    } catch (error) {
      log.warn("an attachment object outlived its row", { key: attachment.key, error });
    }
  }
}
