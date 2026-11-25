import type { Hono } from "hono";

import { parseSearchQuery, queryValues, resolveLogin } from "../../../lib/search-query";
import { visibilityOf } from "../../../store/types";
import {
  accessOf,
  apiUrl,
  canRead,
  htmlUrl,
  iso,
  metaFor,
  nodeId,
  numericId,
  paginate,
  pagination,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { MAX_COMMITS, MAX_RESULTS, repoAllowed } from "./shared";

export function registerCommitSearch(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * `gh search commits`. A bounded scan of each readable repository's default branch, in
   * the same spirit as code search (D27): no commit index, a documented cap, and
   * `incomplete_results` telling the caller the cap was hit rather than pretending the
   * answer is exhaustive.
   */
  api.get("/search/commits", async (c) => {
    const claims = c.get("claims");
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];
    let scanned = 0;
    let incomplete = false;

    // Commit search reads a log, not the review projection: only free text, `author:` and
    // `repo:` can be answered. A query carrying any other qualifier answers nothing
    // rather than quietly matching every commit (the defect this parser replaced).
    const answerable = query.clauses.every(
      (clause) =>
        clause.qualifier === "repo" || clause.qualifier === "author" || clause.qualifier === "sort",
    );
    if (!answerable) {
      return sendJson(c, { total_count: 0, incomplete_results: false, items: [] });
    }

    const authors = queryValues(query, "author");
    const wantedAuthors = authors.positive
      .map((value) => resolveLogin(value, claims.login)?.toLowerCase())
      .filter((value): value is string => value !== undefined);
    const unwantedAuthors = authors.negative
      .map((value) => resolveLogin(value, claims.login)?.toLowerCase())
      .filter((value): value is string => value !== undefined);
    const terms = query.terms.map((term) => term.toLowerCase());

    for (const key of deps.registry.keys()) {
      if (!repoAllowed(query, key)) continue;
      if (items.length >= MAX_RESULTS || scanned >= MAX_COMMITS) {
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

      // Walk from the default branch *commit*, which is what ListCommits takes; passing the
      // branch name is a look-alike that fails and would silently produce no results.
      let branchSha: string | undefined;
      try {
        const refs = await deps.enroute.listRefs(key);
        branchSha = refs.refs.find((ref) => ref.name === refs.defaultBranch)?.objectId;
      } catch {
        continue;
      }
      if (!branchSha) continue;

      let commits;
      try {
        commits = await deps.enroute.listCommits(key, branchSha, { limit: 100 });
      } catch {
        continue;
      }

      for (const commit of commits.commits) {
        scanned++;
        if (items.length >= MAX_RESULTS) {
          incomplete = true;
          break;
        }
        const haystack = `${commit.summary}\n${commit.body ?? ""}`;
        const lowerHaystack = haystack.toLowerCase();
        if (!terms.every((term) => lowerHaystack.includes(term))) continue;
        const author = commit.author.name.toLowerCase();
        if (unwantedAuthors.some((value) => author.includes(value))) continue;
        if (wantedAuthors.length > 0 && !wantedAuthors.some((value) => author.includes(value))) {
          continue;
        }

        items.push({
          sha: commit.id,
          node_id: nodeId("Commit", commit.id),
          url: apiUrl(deps, `/repos/${key}/commits/${commit.id}`),
          html_url: htmlUrl(deps, `/${key}/commit/${commit.id}`),
          commit: {
            message: haystack.trim(),
            author: {
              name: commit.author.name,
              email: commit.author.email,
              date: iso(commit.author.timestamp),
            },
            committer: {
              name: commit.committer.name,
              email: commit.committer.email,
              date: iso(commit.committer.timestamp),
            },
          },
          repository: {
            id: numericId(key),
            full_name: key,
            private: visibilityOf(meta) !== "public",
            visibility: visibilityOf(meta),
            html_url: htmlUrl(deps, `/${key}`),
          },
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
