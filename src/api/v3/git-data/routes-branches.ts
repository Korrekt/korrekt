import type { Hono } from "hono";

import {
  apiUrl,
  loadRepo,
  nodeId,
  paginate,
  pagination,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { protectedRef } from "./refs";
import { restAfterRepoPath } from "./shared";

export function registerBranchTagRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── branches and tags ───────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/branches", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const { refs } = await deps.enroute.listRefs(loaded.key, ["refs/heads/"]);
    const protections = await deps.store.repo(loaded.key).protections.list();
    const items = refs
      .filter((ref) => ref.name.startsWith("refs/heads/"))
      .map((ref) => ({
        name: ref.name.slice("refs/heads/".length),
        commit: {
          sha: ref.objectId,
          url: apiUrl(deps, `/repos/${loaded.key}/commits/${ref.objectId}`),
        },
        protected: protectedRef(protections, ref.name),
      }));

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  const branchHandler = async (c: Parameters<typeof loadRepo>[0]) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const name = restAfterRepoPath(c, "/branches");
    const { refs } = await deps.enroute.listRefs(loaded.key, [`refs/heads/${name}`]);
    const ref = refs.find((candidate) => candidate.name === `refs/heads/${name}`);
    if (!ref) return c.json({ message: "Not Found" }, 404);

    const protections = await deps.store.repo(loaded.key).protections.list();
    return sendJson(c, {
      name,
      commit: {
        sha: ref.objectId,
        url: apiUrl(deps, `/repos/${loaded.key}/commits/${ref.objectId}`),
      },
      protected: protectedRef(protections, ref.name),
    });
  };

  api.get("/repos/:owner/:repo/branches/*", branchHandler);

  api.get("/repos/:owner/:repo/tags", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const { refs } = await deps.enroute.listRefs(loaded.key, ["refs/tags/"]);
    const items = refs
      .filter((ref) => ref.name.startsWith("refs/tags/"))
      .map((ref) => {
        const tag = ref.name.slice("refs/tags/".length);
        return {
          name: tag,
          commit: {
            sha: ref.objectId,
            url: apiUrl(deps, `/repos/${loaded.key}/commits/${ref.objectId}`),
          },
          // 0080: a tag's archive is the tag's own commit, built by Korrekt from the tree.
          zipball_url: apiUrl(deps, `/repos/${loaded.key}/zipball/${encodeURIComponent(tag)}`),
          tarball_url: apiUrl(deps, `/repos/${loaded.key}/tarball/${encodeURIComponent(tag)}`),
          node_id: nodeId("Tag", ref.name),
        };
      });

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });
}
