import type { Hono } from "hono";

import type { EnrouteCommit } from "../../../enroute/api/objects";
import { diffText, patchText, renderChanges, sendDiff } from "../diffs";
import {
  apiUrl,
  htmlUrl,
  loadRepo,
  readCommit,
  resolveRef,
  sendJson,
  type ApiDeps,
  type ApiEnv,
  commitTimestamp,
} from "../helpers";
import { changeJson, commitJson } from "./commits";
import { restAfterRepoPath } from "./shared";

export function registerCompareRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── compare ─────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/compare/*", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const rawSpec = restAfterRepoPath(c, "/compare");
    const accept = c.req.header("accept") ?? "";
    const suffix = rawSpec.endsWith(".patch")
      ? "patch"
      : rawSpec.endsWith(".diff")
        ? "diff"
        : undefined;
    const format =
      suffix ??
      (accept.includes("vnd.github") && accept.includes("patch")
        ? "patch"
        : accept.includes("vnd.github") && accept.includes("diff")
          ? "diff"
          : undefined);
    const spec = suffix ? rawSpec.slice(0, -suffix.length - 1) : rawSpec;
    const [baseRef, headRef] = spec.split("...");
    if (!baseRef || !headRef) {
      return c.json({ message: "compare needs base...head" }, 422);
    }

    const base = await resolveRef(deps, loaded.key, baseRef);
    const head = await resolveRef(deps, loaded.key, headRef);
    if (!base || !head) return c.json({ message: "Not Found" }, 404);

    const same = base.sha === head.sha;
    const baseIsAncestor = same
      ? true
      : await deps.enroute.isAncestor(loaded.key, base.sha, head.sha);
    const headIsAncestor = same
      ? true
      : await deps.enroute.isAncestor(loaded.key, head.sha, base.sha);

    const status = same
      ? "identical"
      : baseIsAncestor
        ? "ahead"
        : headIsAncestor
          ? "behind"
          : "diverged";

    const commits: EnrouteCommit[] = [];
    if (!same) {
      let token = "";
      for (let page = 0; page < 3; page++) {
        const result = await deps.enroute.listCommits(loaded.key, head.sha, {
          limit: 100,
          pageToken: token,
        });
        for (const commit of result.commits) {
          if (commit.id === base.sha) break;
          commits.push(commit);
        }
        if (result.commits.some((commit) => commit.id === base.sha)) break;
        token = result.nextPageToken;
        if (!token) break;
      }
    }

    const diff = same
      ? { changes: [], truncated: false }
      : await deps.enroute.diffCommit(loaded.key, head.sha, base.sha);

    const baseCommit = await readCommit(deps, loaded.key, base.sha);
    const headCommit = await readCommit(deps, loaded.key, head.sha);
    const bases = await deps.enroute.findMergeBases(loaded.key, base.sha, head.sha);
    const mergeBase = bases.baseCommitIds[0]
      ? await readCommit(deps, loaded.key, bases.baseCommitIds[0])
      : undefined;

    if (format) {
      const rendered = await renderChanges(deps, loaded.key, diff.changes);
      const body = diffText(rendered.files);
      return sendDiff(
        c,
        format === "patch" && head
          ? patchText(body, {
              sha: head.sha,
              author: headCommit?.author ?? { name: "", email: "" },
              date: headCommit ? commitTimestamp(headCommit) : 0,
              subject: headCommit?.summary ?? `${baseRef}...${headRef}`,
            })
          : body,
      );
    }

    return sendJson(c, {
      url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}`),
      html_url: htmlUrl(deps, `/${loaded.key}/compare/${spec}`),
      permalink_url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}`),
      diff_url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}.diff`),
      patch_url: apiUrl(deps, `/repos/${loaded.key}/compare/${spec}.patch`),
      base_commit: baseCommit ? await commitJson(deps, loaded.key, baseCommit) : null,
      merge_base_commit: mergeBase ? await commitJson(deps, loaded.key, mergeBase) : null,
      status,
      ahead_by: commits.length,
      behind_by: headIsAncestor && !same ? 1 : 0,
      total_commits: commits.length,
      commits: await Promise.all(commits.map((commit) => commitJson(deps, loaded.key, commit))),
      files: diff.changes.map((change) => changeJson(deps, loaded.key, change)),
      truncated: diff.truncated,
    });
  });
}
