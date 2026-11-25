import type { Hono } from "hono";

import {
  matchesSearchQuery,
  parseSearchQuery,
  type SearchSubject,
} from "../../../lib/search-query";
import {
  accessOf,
  canRead,
  metaFor,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { repoAllowed } from "./shared";

export function registerRepositorySearch(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/search/repositories", async (c) => {
    const claims = c.get("claims");
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];

    // With free-text terms, ask the index which repositories can match at all and skip
    // the rest. Qualifiers still decide; the index only narrows (0023). The JSONL test
    // double has no index, so it keeps scanning.
    const searchStore = deps.store as {
      search?: (input: { terms: string[]; kinds?: string[] }) => Promise<Array<{ id: string }>>;
    };
    const indexed =
      query.terms.length > 0 && searchStore.search
        ? new Set(
            (await searchStore.search({ terms: query.terms, kinds: ["repositories"] })).map(
              (hit) => hit.id,
            ),
          )
        : undefined;

    for (const key of deps.registry.keys()) {
      if (!repoAllowed(query, key)) continue;
      if (indexed && !indexed.has(key)) continue;

      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;

      const subject: SearchSubject = {
        kind: "repository",
        repo: key,
        // Repository search reads the name, the description and the topics. A README is
        // not in the projection (`RepositoryMeta` has none), so `in:readme` matches none.
        title: key,
        body: meta.description,
        topics: meta.topics ?? [],
        archived: meta.archived,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      };
      if (!matchesSearchQuery(query, subject, { viewer: claims.login })) continue;
      items.push(await repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
    });
  });
}
