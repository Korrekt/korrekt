import type { Hono } from "hono";

import { diffText, patchText, renderChanges, sendDiff } from "../diffs";
import { loadSigningKeys } from "../signing-keys";
import {
  loadRepo,
  paginate,
  pagination,
  readCommit,
  repositoryJson,
  resolveRef,
  sendJson,
  setLink,
  userJson,
  type ApiDeps,
  type ApiEnv,
  commitTimestamp,
} from "../helpers";
import { changeJson, commitJson, commitsPage, gitCommitJson, loginFromEmail } from "./commits";

export function registerCommitReadRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── commits ─────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/git/commits/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const commit = await readCommit(deps, loaded.key, c.req.param("sha"));
    if (!commit) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, gitCommitJson(deps, loaded.key, commit));
  });

  api.get("/repos/:owner/:repo/commits", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const resolved = await resolveRef(deps, loaded.key, c.req.query("sha"));
    if (!resolved) return c.json({ message: "Not Found" }, 404);

    const page = pagination(c);
    const result = await commitsPage(deps, loaded.key, resolved.sha, page.page, page.perPage);

    if (result.nextPageToken) {
      const url = new URL(c.req.url);
      url.searchParams.set("page", String(page.page + 1));
      url.searchParams.set("per_page", String(page.perPage));
      c.header("Link", `<${url.toString()}>; rel="next"`);
    }

    // One key set for the page: parsing keys is the expensive half, verifying is not.
    const keys = await loadSigningKeys(deps);
    return sendJson(
      c,
      await Promise.all(result.commits.map((commit) => commitJson(deps, loaded.key, commit, keys))),
    );
  });

  api.get("/repos/:owner/:repo/commits/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const raw = c.req.param("sha");
    const accept = c.req.header("accept") ?? "";
    const suffix = raw.endsWith(".patch") ? "patch" : raw.endsWith(".diff") ? "diff" : undefined;
    const format =
      suffix ??
      (accept.includes("vnd.github") && accept.includes("patch")
        ? "patch"
        : accept.includes("vnd.github") && accept.includes("diff")
          ? "diff"
          : undefined);
    const ref = suffix ? raw.slice(0, -suffix.length - 1) : raw;

    const resolved = await resolveRef(deps, loaded.key, ref);
    if (!resolved) return c.json({ message: "Not Found" }, 404);

    const commit = await readCommit(deps, loaded.key, resolved.sha);
    if (!commit) return c.json({ message: "Not Found" }, 404);

    const diff = await deps.enroute.diffCommit(loaded.key, commit.id);
    if (format) {
      const rendered = await renderChanges(deps, loaded.key, diff.changes);
      const body = diffText(rendered.files);
      return sendDiff(
        c,
        format === "patch"
          ? patchText(body, {
              sha: commit.id,
              author: commit.author,
              date: commitTimestamp(commit),
              subject: commit.summary,
            })
          : body,
      );
    }

    const rendered = await renderChanges(deps, loaded.key, diff.changes);
    const json = await commitJson(deps, loaded.key, commit);
    json.files = diff.changes.map((change, index) => {
      const stat = rendered.stats[index];
      return {
        ...changeJson(deps, loaded.key, change),
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        changes: (stat?.additions ?? 0) + (stat?.deletions ?? 0),
      };
    });
    json.stats = {
      additions: rendered.stats.reduce((total, stat) => total + stat.additions, 0),
      deletions: rendered.stats.reduce((total, stat) => total + stat.deletions, 0),
      total: diff.changes.length,
    };

    return sendJson(c, json);
  });

  // ── contributors ───────────────────────────────────────────────────────
  // `contributors_url` is advertised by `repositoryJson`, so it must answer. An empty list
  // is an answer; a 404 teaches a client that the repository is broken.

  /**
   * The authors the commit log proves, and nothing else. There is no user table (D3), so a
   * commit author is matched to a login by the local part of the email — the same rule
   * `commitJson` uses for `author`, so the two views agree. A commit whose author email has
   * no local part contributes no contributor rather than being invented.
   *
   * The scan is bounded (D27): `contributions` counts commits in the scanned history, not a
   * lifetime total, which is what keeps an unindexed forge answering instead of hanging.
   */
  const CONTRIBUTOR_SCAN = 100;
  api.get("/repos/:owner/:repo/contributors", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const counts = new Map<string, number>();
    const resolved = await resolveRef(deps, loaded.key);
    if (resolved) {
      const { commits } = await deps.enroute.listCommits(loaded.key, resolved.sha, {
        limit: CONTRIBUTOR_SCAN,
      });
      for (const commit of commits) {
        const login = loginFromEmail(commit.author.email);
        if (login) counts.set(login, (counts.get(login) ?? 0) + 1);
      }
    }

    const items = await Promise.all(
      [...counts.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .map(async ([login, contributions]) => ({
          ...(await userJson(deps, login)),
          contributions,
        })),
    );

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });
}
