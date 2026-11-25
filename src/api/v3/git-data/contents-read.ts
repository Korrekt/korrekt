import type { Hono } from "hono";

import { mediaTypeFor } from "../../../lib/media-type";
import { apiUrl, htmlUrl, loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { restAfterRepoPath } from "./shared";
import { fileUrl, readTreeLevel } from "./trees";

export function registerContentsReadRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const handler = async (c: Parameters<typeof loadRepo>[0]) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const path = restAfterRepoPath(c, "/contents");
    const level = await readTreeLevel(deps, loaded.key, c.req.query("ref"), path);
    if (!level) return c.json({ message: "Not Found" }, 404);

    const entry = path === "" ? undefined : level.walk.find((item) => item.path === path);
    const isDirectory =
      path === "" || entry?.kind === "tree" || (!entry && level.entries.length > 0);

    if (entry?.kind === "blob") {
      const object = await deps.enroute.getObject(loaded.key, entry.objectId);
      const raw = c.req.header("accept")?.includes("vnd.github.raw");

      if (raw) {
        // The bytes are in hand, so the type is a fact rather than a guess: a client that
        // asks for a blob should not have to sniff what the server already holds.
        return c.newResponse(Uint8Array.from(object.data), 200, {
          "content-type": mediaTypeFor(path, object.data),
          "content-length": String(object.data.length),
        });
      }

      const name = path.split("/").pop() ?? path;
      return sendJson(c, {
        type: "file",
        encoding: "base64",
        size: object.header.size,
        name,
        path,
        content: object.data.toBase64(),
        sha: entry.objectId,
        url: apiUrl(deps, `/repos/${loaded.key}/contents/${path}`),
        html_url: fileUrl(deps, loaded.key, level.ref, path),
        git_url: apiUrl(deps, `/repos/${loaded.key}/git/blobs/${entry.objectId}`),
        download_url: htmlUrl(
          deps,
          `/${loaded.key}/raw/${level.ref}/${path.split("/").map(encodeURIComponent).join("/")}`,
        ),
        _links: {
          self: apiUrl(deps, `/repos/${loaded.key}/contents/${path}`),
          git: apiUrl(deps, `/repos/${loaded.key}/git/blobs/${entry.objectId}`),
          html: fileUrl(deps, loaded.key, level.ref, path),
        },
      });
    }

    if (!isDirectory) return c.json({ message: "Not Found" }, 404);

    const prefix = path === "" ? "" : `${path}/`;
    const children = level.entries
      .map((item) => {
        const childPath = item.path;
        const name = childPath.slice(prefix.length);
        const type = item.kind === "tree" ? "dir" : "file";
        return {
          type,
          name,
          path: childPath,
          sha: item.objectId,
          // No `size`, for the same reason the tree route has none: Enroute's tree entries
          // carry a path, a kind and an object id, not a byte count. A zero here would be a
          // length nobody measured; a client that needs one reads the blob.
          url: apiUrl(deps, `/repos/${loaded.key}/contents/${childPath}`),
          html_url: fileUrl(deps, loaded.key, level.ref, childPath),
          git_url: apiUrl(
            deps,
            `/repos/${loaded.key}/git/${item.kind === "tree" ? "trees" : "blobs"}/${item.objectId}`,
          ),
          download_url:
            item.kind === "tree"
              ? null
              : htmlUrl(
                  deps,
                  `/${loaded.key}/raw/${level.ref}/${childPath.split("/").map(encodeURIComponent).join("/")}`,
                ),
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));

    const response = sendJson(c, children);
    // GitHub answers a directory as a bare array, so there is nowhere inside it to say that
    // Enroute stopped walking the tree. The header says it without changing the shape a
    // client expects; it is sent only when the listing really is a prefix of the directory.
    if (level.truncated) response.headers.set("x-korrekt-truncated", "true");
    return response;
  };

  api.get("/repos/:owner/:repo/contents", handler);
  api.get("/repos/:owner/:repo/contents/*", handler);
}
