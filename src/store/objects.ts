import { mkdirSync, rmSync, statSync } from "node:fs";
import { copyFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Where uploaded files live (0024).
 *
 * The interface is only what the routes need: bytes in, bytes out, a size for the
 * existence check a download makes, and delete. Keys are the repository-relative paths
 * this project already used on disk, so the volume backend and an object backend hold the
 * same names and a deployment can be read by either after the switch.
 */
export interface StoredObject {
  body: ReadableStream<Uint8Array>;
  size?: number;
  contentType?: string;
}

export interface ObjectStore {
  put(key: string, body: Uint8Array | Blob, contentType?: string): Promise<void>;
  /**
   * Stores a file the caller wrote locally, without loading it into memory. A release
   * asset is streamed to a temporary file first so its size can be refused before it is
   * stored; multipart uploads are how the S3 backend takes it from there.
   */
  putFile(key: string, path: string, contentType?: string): Promise<void>;
  get(key: string): Promise<StoredObject | undefined>;
  head(key: string): Promise<{ size: number; contentType?: string } | undefined>;
  delete(key: string): Promise<void>;
  /** Removes everything under a prefix, for a repository that is being deleted. */
  deletePrefix(prefix: string): Promise<void>;
  /** Best effort at boot: create the bucket when the backend supports it. */
  ensure?(): Promise<void>;
}

export const avatarKey = (file: string) => `avatars/${file}`;

/**
 * A file on a comment (0099). The comment id is the owner, so the key needs no issue number
 * and is the same whether the comment is on an issue or a pull.
 */
export const commentAttachmentKey = (
  repoKey: string,
  commentId: string,
  id: string,
  file: string,
) => `${repoKey}/comments/${commentId}/attachments/${id}-${file}`;

export const assetKey = (repoKey: string, releaseId: string, file: string) =>
  `${repoKey}/assets/${releaseId}/${file}`;

export const artifactKey = (repoKey: string, runId: string, file: string) =>
  `${repoKey}/runs/${runId}/artifacts/${file}`;

/** A file on an issue (0095), under the issue that carries its ledger entry. */
export const attachmentKey = (repoKey: string, issueNumber: number, id: string, name: string) =>
  `${repoKey}/issues/${issueNumber}/attachments/${id}-${name}`;

/**
 * One chunk of a job's log. The sequence is zero-padded so a listing reads in order, and
 * the job id keeps two jobs of one run apart.
 */
export const logChunkKey = (repoKey: string, runId: string, jobId: string, sequence: number) =>
  `${repoKey}/runs/${runId}/logs/${jobId}/${String(sequence).padStart(6, "0")}.chunk`;

/**
 * A key this store generated, and nothing else.
 *
 * The disk backend joins the key onto the data directory, so a segment that could climb
 * (`..`), start an absolute path, or arrive with a separator inside it would escape it.
 * Names inside a segment are free to contain anything a release asset may be called; only
 * path structure is refused.
 */
function safeKey(key: string): string[] {
  if (key.includes("\\") || key.includes("\0") || key.startsWith("/")) {
    throw new Error(`refusing an unsafe object key: ${key}`);
  }
  const segments = key.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`refusing an unsafe object key: ${key}`);
  }
  return segments;
}

/** The pre-0024 layout, byte for byte: `KORREKT_DATA_DIR/<key>`. */
export class DiskObjectStore implements ObjectStore {
  constructor(private readonly root: string) {}

  private pathFor(key: string): string {
    return join(this.root, ...safeKey(key));
  }

  async put(key: string, body: Uint8Array | Blob, _contentType?: string): Promise<void> {
    const path = this.pathFor(key);
    mkdirSync(dirname(path), { recursive: true });
    // A power cut must not leave half a file under the name a row points at; the rename
    // is the same filesystem, so it is one step.
    const temporary = `${path}.tmp-${crypto.randomUUID()}`;
    try {
      await Bun.write(temporary, body);
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }

  async putFile(key: string, source: string, _contentType?: string): Promise<void> {
    const path = this.pathFor(key);
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.tmp-${crypto.randomUUID()}`;
    try {
      copyFileSync(source, temporary);
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }

  async get(key: string): Promise<StoredObject | undefined> {
    const file = Bun.file(this.pathFor(key));
    if (!(await file.exists())) return undefined;
    return { body: file.stream(), size: file.size };
  }

  async head(key: string): Promise<{ size: number } | undefined> {
    try {
      return { size: statSync(this.pathFor(key)).size };
    } catch {
      return undefined;
    }
  }

  async delete(key: string): Promise<void> {
    rmSync(this.pathFor(key), { force: true });
  }

  async deletePrefix(prefix: string): Promise<void> {
    const withoutSlash = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    rmSync(join(this.root, ...safeKey(withoutSlash)), { recursive: true, force: true });
  }
}
