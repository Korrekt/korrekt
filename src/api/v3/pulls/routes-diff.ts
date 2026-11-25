import type { Hono } from "hono";

import { renderChanges } from "../diffs";
import { unifiedDiff } from "../../../lib/diff";
import { commitJson } from "../git-data";
import { apiUrl, htmlUrl, loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { crossRepositoryRefusal } from "./head";
import { findPull, pullNumber } from "./shared";

export function registerPullDiffRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls/:number/files", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const refused = crossRepositoryRefusal(c, loaded.key, pull);
    if (refused) return refused;

    const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    const diff = await deps.enroute.diffCommit(loaded.key, pull.headSha, base);
    const rendered = await renderChanges(deps, loaded.key, diff.changes);

    return sendJson(
      c,
      diff.changes.map((change, index) => {
        const stat = rendered.stats[index];
        const file = rendered.files[index];
        return {
          sha: change.newObjectId ?? change.oldObjectId ?? "",
          filename: change.path,
          status: change.oldObjectId ? (change.newObjectId ? "modified" : "removed") : "added",
          additions: stat?.additions ?? 0,
          deletions: stat?.deletions ?? 0,
          changes: (stat?.additions ?? 0) + (stat?.deletions ?? 0),
          ...(file ? { patch: unifiedDiff(file) } : {}),
          blob_url: apiUrl(
            deps,
            `/repos/${loaded.key}/git/blobs/${change.newObjectId ?? change.oldObjectId ?? ""}`,
          ),
          raw_url: htmlUrl(deps, `/${loaded.key}/raw/${pull.headRef}/${change.path}`),
          contents_url: apiUrl(
            deps,
            `/repos/${loaded.key}/contents/${change.path}?ref=${encodeURIComponent(pull.headRef)}`,
          ),
        };
      }),
    );
  });

  api.get("/repos/:owner/:repo/pulls/:number/commits", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const refused = crossRepositoryRefusal(c, loaded.key, pull);
    if (refused) return refused;

    const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    // Typed, because an untyped array accepted a promise and served `[{}]`.
    const commits: Record<string, unknown>[] = [];
    let token = "";

    for (let page = 0; page < 3; page++) {
      const result = await deps.enroute.listCommits(loaded.key, pull.headSha, {
        limit: 100,
        pageToken: token,
      });
      for (const commit of result.commits) {
        if (commit.id === base) break;
        commits.push(await commitJson(deps, loaded.key, commit));
      }
      if (result.commits.some((commit) => commit.id === base)) break;
      token = result.nextPageToken;
      if (!token) break;
    }

    // Oldest first, as GitHub lists them: the walk is head-first for its stop condition,
    // and `gh` and editors print this array in order.
    return sendJson(c, commits.reverse());
  });
}
