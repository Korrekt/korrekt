import type { Hono } from "hono";

import {
  accessOf,
  apiUrl,
  canRead,
  htmlUrl,
  metaFor,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import {
  MAX_BYTES,
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_RESULTS,
  parseCodeQuery,
  snippet,
} from "./shared";

export function registerCodeSearch(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/search/code", async (c) => {
    const claims = c.get("claims");
    const filters = parseCodeQuery(c.req.query("q") ?? "");

    if (filters.text.length < 2) {
      return sendJson(c, { total_count: 0, incomplete_results: false, items: [] });
    }

    const items: Array<Record<string, unknown>> = [];
    let files = 0;
    let bytes = 0;
    let incomplete = false;

    for (const key of deps.registry.keys()) {
      if (filters.repo && key !== filters.repo) continue;
      if (items.length >= MAX_RESULTS || files >= MAX_FILES || bytes >= MAX_BYTES) {
        incomplete = true;
        break;
      }

      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;

      let branch = meta.defaultBranch;
      let branchSha: string | undefined;
      try {
        const refs = await deps.enroute.listRefs(key);
        branch = refs.defaultBranch.replace(/^refs\/heads\//, "") || branch;
        branchSha = refs.refs.find((ref) => ref.name === refs.defaultBranch)?.objectId;
      } catch {
        continue;
      }

      let tree;
      try {
        tree = await deps.enroute.listTree(key, branchSha ?? branch);
      } catch {
        continue;
      }
      if (tree.entries.length > 2000) incomplete = true;

      for (const entry of tree.entries.slice(0, 2000)) {
        if (items.length >= MAX_RESULTS || files >= MAX_FILES || bytes >= MAX_BYTES) {
          incomplete = true;
          break;
        }
        if (entry.kind !== "blob") continue;
        if (filters.path && !entry.path.toLowerCase().includes(filters.path)) continue;

        files++;
        let object;
        try {
          object = await deps.enroute.getObject(key, entry.objectId, {
            maxBytes: MAX_FILE_BYTES,
          });
        } catch {
          continue;
        }
        if (object.header.kind !== "blob") continue;
        bytes += object.data.length;
        if (object.data.subarray(0, 8000).includes(0)) continue;

        const text = new TextDecoder().decode(object.data);
        const index = text.toLowerCase().indexOf(filters.text);
        if (index === -1) continue;

        const fragment = snippet(text, index, filters.text.length);
        const offset = Math.max(0, index - 120);
        const line = text.slice(0, index).split("\n").length;
        const url = apiUrl(deps, `/repos/${key}/contents/${entry.path}`);
        items.push({
          name: entry.path.split("/").pop() ?? entry.path,
          path: entry.path,
          sha: entry.objectId,
          url,
          html_url: htmlUrl(deps, `/${key}/blob/${branch}/${entry.path}#L${line}`),
          git_url: apiUrl(deps, `/repos/${key}/git/blobs/${entry.objectId}`),
          repository: await repositoryJson(deps, meta, repo, claims),
          score: 1,
          text_matches: [
            {
              object_url: url,
              object_type: "FileContent",
              property: "content",
              fragment,
              matches: [
                {
                  text: text.slice(index, index + filters.text.length),
                  indices: [index - offset, index - offset + filters.text.length],
                },
              ],
            },
          ],
        });
      }
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: incomplete,
      items: paginate(items, page),
    });
  });
}
