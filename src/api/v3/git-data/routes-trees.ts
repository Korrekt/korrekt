import type { Hono } from "hono";

import { apiUrl, loadRepo, nodeId, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { readTreeLevel, treeMode } from "./trees";

export function registerTreeBlobRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── trees and blobs ─────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/git/trees/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const recursive = ["1", "true"].includes(c.req.query("recursive") ?? "");
    const level = await readTreeLevel(deps, loaded.key, c.req.param("sha"));
    if (!level) return c.json({ message: "Not Found" }, 404);

    const entries = recursive ? level.walk : level.entries;

    return sendJson(c, {
      sha: level.sha,
      url: apiUrl(deps, `/repos/${loaded.key}/git/trees/${level.sha}`),
      tree: entries.map((entry) => ({
        path: entry.path,
        mode: treeMode(entry.kind),
        type: entry.kind,
        sha: entry.objectId,
        // A tree entry carries the sha and the kind, not the blob's length. GitHub fills
        // `size` in; a zero here would be a length the server never counted, so the field
        // is absent and a client that needs it reads the blob.
        url: apiUrl(
          deps,
          `/repos/${loaded.key}/git/${entry.kind === "tree" ? "trees" : "blobs"}/${entry.objectId}`,
        ),
      })),
      truncated: level.truncated,
    });
  });

  api.get("/repos/:owner/:repo/git/blobs/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const object = await deps.enroute.getObject(loaded.key, c.req.param("sha"));
    if (object.header.kind !== "blob") return c.json({ message: "Not Found" }, 404);

    return sendJson(c, {
      sha: c.req.param("sha"),
      node_id: nodeId("Blob", c.req.param("sha")),
      size: object.header.size,
      url: apiUrl(deps, `/repos/${loaded.key}/git/blobs/${c.req.param("sha")}`),
      content: object.data.toBase64(),
      encoding: "base64",
    });
  });
}
