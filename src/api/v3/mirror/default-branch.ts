import { log } from "../../../lib/logger";

import { type MirrorDeps } from "./types";

/**
 * Make the repository's default branch real, on both sides.
 *
 * `adopted` is the branch the record settled on when its own default did not exist after a
 * fetch; `recreate` is the branch Enroute has to be told, which is set when Enroute's own
 * HEAD disagrees with the record — adopting in the record alone leaves `git clone` reading
 * a HEAD that points nowhere.
 *
 * Only `main` and `master` are candidates: guessing louder than that would rename a
 * repository's default branch because an upstream happened to have a `develop`.
 */
export async function alignDefaultBranch(
  deps: MirrorDeps,
  key: string,
): Promise<{ adopted?: string; recreate?: string }> {
  const store = deps.store;
  let meta = await store.repositories.get(key);
  if (!meta) return {};

  let heads: Set<string>;
  let head: string;
  try {
    const [listed, repository] = await Promise.all([
      deps.enroute.listRefs(key, ["refs/heads/"]),
      deps.enroute.getRepository(key),
    ]);
    heads = new Set(listed.refs.map((ref) => ref.name));
    head = repository.defaultBranch;
  } catch {
    // The refs or the repository cannot be read, so nothing is claimed about either.
    return {};
  }

  let adopted: string | undefined;
  if (!heads.has(`refs/heads/${meta.defaultBranch}`)) {
    const candidate = ["main", "master"].find((branch) => heads.has(`refs/heads/${branch}`));
    if (candidate) {
      try {
        meta = { ...meta, defaultBranch: candidate, version: meta.version + 1 };
        await store.repositories.put(meta, meta.version - 1);
        adopted = candidate;
        log.info("adopted the fetched default branch", { repo: key, branch: candidate });
      } catch (error) {
        log.warn("could not adopt the upstream's default branch", { repo: key, error });
      }
    }
  }

  const wanted = `refs/heads/${meta.defaultBranch}`;
  // Recreating for a HEAD that already points at a branch this repository does not have is
  // the same fix, so the test is "does HEAD name an existing branch", not "does it differ".
  const stale = head !== wanted && !heads.has(head);
  return {
    ...(adopted ? { adopted } : {}),
    ...(stale && heads.has(wanted) ? { recreate: meta.defaultBranch } : {}),
  };
}
