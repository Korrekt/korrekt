import type { Hono } from "hono";

import { createZip } from "../../ci/zip";
import { listTreeBlobs } from "../../enroute/git/tree";
import { createTar, MAX_TAR_NAME } from "../../lib/tar";
import {
  apiError,
  loadRepo,
  nameOf,
  resolveRef,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/**
 * Source archives: `zipball` and `tarball` of one ref (0080).
 *
 * Enroute owns the objects and does not build archives, so Korrekt walks the tree it
 * already lists and reads the blobs it already reads. Nothing here speaks the Git wire
 * protocol: this is a zip of a tree, which is what GitHub and Forgejo serve from the same
 * two paths.
 *
 * The archive is built in memory, so it is capped twice — entries and bytes — and a
 * repository past either cap is told to clone instead. That sentence is the whole reason
 * for a limit: a forge whose archive route kills the process is worse than one that
 * refuses legibly.
 */
export const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRIES = 50_000;

/** The ref a wildcard route carries, decoded, with the leading slash removed. */
function refAfter(c: ApiContext, segment: string): string {
  const raw = c.req.path;
  const at = raw.indexOf(`/${segment}/`);
  const rest = at === -1 ? "" : raw.slice(at + segment.length + 2);
  try {
    return decodeURIComponent(rest.replace(/^\/+/, ""));
  } catch {
    return rest.replace(/^\/+/, "");
  }
}

export function registerArchiveRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  async function archive(c: ApiContext, format: "zip" | "tar.gz", ref: string): Promise<Response> {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const resolved = await resolveRef(deps, loaded.key, ref);
    if (!resolved) return c.json({ message: "Not Found" }, 404);

    const blobs = await listTreeBlobs(deps.enroute, loaded.key, resolved.sha, {
      maxEntries: MAX_ARCHIVE_ENTRIES,
    });
    if (!blobs) {
      return apiError(
        c,
        413,
        `This repository has more than ${MAX_ARCHIVE_ENTRIES} files; clone it instead of downloading an archive.`,
      );
    }

    // One stable prefix, so an unpacked archive is the name a person expects on disk and
    // two downloads of one commit hold the same paths.
    const prefix = `${nameOf(loaded.key)}-${resolved.sha.slice(0, 7)}`;
    const entries: Array<{ name: string; data: Uint8Array }> = [];
    let total = 0;

    for (const [path, objectId] of [...blobs.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      let data: Uint8Array;
      try {
        data = (
          await deps.enroute.getObject(loaded.key, objectId, {
            maxBytes: MAX_ARCHIVE_BYTES - total,
          })
        ).data;
      } catch (error) {
        // A blob past what is left of the cap is the archive's answer, not a 500 about
        // an object read: the caller asked for a file that is too large to build.
        if (total >= MAX_ARCHIVE_BYTES || /max|size|too large/i.test(String(error))) {
          return apiError(
            c,
            413,
            `This archive is larger than ${Math.floor(MAX_ARCHIVE_BYTES / (1024 * 1024))} MiB; clone instead.`,
          );
        }
        throw error;
      }
      total += data.length;
      if (total > MAX_ARCHIVE_BYTES) {
        return apiError(
          c,
          413,
          `This archive is larger than ${Math.floor(MAX_ARCHIVE_BYTES / (1024 * 1024))} MiB; clone instead.`,
        );
      }
      entries.push({ name: `${prefix}/${path}`, data });
    }

    const filename = `${nameOf(loaded.key)}-${resolved.sha.slice(0, 7)}.${format}`;
    let body: Uint8Array;
    if (format === "zip") {
      body = createZip(entries, new Date(deps.now() * 1000), { deflate: true });
    } else {
      try {
        // `Uint8Array<ArrayBuffer>` is what both writers return; Bun's signature is
        // narrower than the platform's type, so the array is rebuilt once here.
        body = Bun.gzipSync(new Uint8Array(createTar(entries, deps.now())));
      } catch {
        // A path longer than ustar holds is the one thing tar cannot carry here.
        return apiError(
          c,
          422,
          `This repository has a path longer than ${MAX_TAR_NAME} bytes; download the zipball instead.`,
        );
      }
    }

    return c.body(new Uint8Array(body), 200, {
      "content-type": format === "zip" ? "application/zip" : "application/gzip",
      "content-disposition": `attachment; filename="${filename}"`,
    });
  }

  // The ref wildcard is last, so `foo/bar` and a tag with a slash both resolve.
  api.get("/repos/:owner/:repo/zipball/*", (c) => archive(c, "zip", refAfter(c, "zipball")));
  api.get("/repos/:owner/:repo/tarball/*", (c) => archive(c, "tar.gz", refAfter(c, "tarball")));
  // GitHub's other spelling, which codeload links and some scripts use:
  // `archive/<ref>.zip` and `archive/<ref>.tar.gz`.
  api.get("/repos/:owner/:repo/archive/*", async (c): Promise<Response> => {
    const rest = refAfter(c, "archive");
    if (rest.endsWith(".tar.gz")) return archive(c, "tar.gz", rest.slice(0, -7));
    if (rest.endsWith(".zip")) return archive(c, "zip", rest.slice(0, -4));
    return c.json({ message: "Not Found" }, 404);
  });
}
