import { EnrouteError } from "../../../enroute/grpc/status";
import { isVisibility, visibilityOf, type RepositoryMeta } from "../../../store/types";
import type { EnrouteRepository } from "../../../enroute/api/repository";
import {
  accessOf,
  apiError,
  canRead,
  metaFor,
  ownerOf,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  type ApiDeps,
} from "../helpers";

export async function listRepositoriesFor(
  c: Parameters<typeof apiError>[0],
  deps: ApiDeps,
  ownerFilter?: string,
  options: { publicOnly?: boolean } = {},
): Promise<Response> {
  const claims = c.get("claims");
  // An unknown value is not an empty list: GitHub's clients send `all|public|private`,
  // and a typo should read as "no filter" rather than as "nothing is visible".
  const asked = c.req.query("visibility");
  const visibility = isVisibility(asked) || asked === "all" ? asked : "all";
  const sort = c.req.query("sort") ?? "updated";
  const direction = c.req.query("direction") === "asc" ? 1 : -1;
  // Resolved once per request. `repositoryJson` would otherwise resolve it again for
  // every repository, which reads the group rosters once per row (performance.md).
  const access = await accessOf(c);

  // The page is what gets JSON. Building a document for every repository — with its
  // counts and owner — to then keep a hundred of them made this route's cost follow the
  // repository count instead of the page size.
  const items: Array<{ meta: RepositoryMeta; repo: EnrouteRepository; sortKey: string }> = [];

  for (const key of deps.registry.keys()) {
    if (ownerFilter && ownerOf(key) !== ownerFilter) continue;

    let repo;
    try {
      repo = await deps.enroute.getRepository(key);
    } catch (error) {
      // A repository deleted between the registry refresh and this read.
      if (error instanceof EnrouteError && error.code === 5) continue;
      throw error;
    }

    const meta = await metaFor(deps, key, repo, claims);
    if (!canRead(access, key, meta)) continue;
    const state = visibilityOf(meta);
    if (options.publicOnly && state !== "public") continue;
    // GitHub's filter names public and private; the ladder has two more rungs, and a
    // caller asking for one of them gets exactly that rung rather than a guess.
    if (visibility !== "all" && visibility !== state) continue;

    items.push({
      meta,
      repo,
      sortKey:
        sort === "full_name"
          ? key
          : sort === "created"
            ? String(meta.createdAt)
            : String(repo.lastPush ?? meta.updatedAt),
    });
  }

  items.sort((left, right) =>
    left.sortKey < right.sortKey ? -direction : left.sortKey > right.sortKey ? direction : 0,
  );

  const page = pagination(c);
  setLink(c, items.length, page);
  return sendJson(
    c,
    await Promise.all(
      paginate(items, page).map((item) =>
        repositoryJson(deps, item.meta, item.repo, claims, access),
      ),
    ),
  );
}
