import { type ApiDeps } from "./deps";

/** Resolve a branch, tag or commit id to a commit id. */
export async function resolveRef(
  deps: ApiDeps,
  key: string,
  ref?: string,
): Promise<{ name: string; sha: string } | undefined> {
  const { refs, defaultBranch } = await deps.enroute.listRefs(key);
  // Korrekt's record wins over Enroute's HEAD: Enroute reads a default branch only when it
  // creates the repository and cannot be told a different one afterwards, so a mirror that
  // adopted the upstream's branch would read its own HEAD as a ref that is not there.
  const recorded = (await deps.store.repositories.get(key))?.defaultBranch;
  const fallback = (recorded ?? defaultBranch).replace(/^refs\/heads\//, "");
  const wanted = ref && ref !== "" ? ref : fallback;

  const found = refs.find(
    (candidate) =>
      candidate.name === `refs/heads/${wanted}` || candidate.name === `refs/tags/${wanted}`,
  );
  if (found) return { name: wanted, sha: found.objectId };

  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(wanted)) {
    return { name: wanted, sha: wanted };
  }

  return undefined;
}

export async function readCommit(deps: ApiDeps, key: string, sha: string) {
  const result = await deps.enroute.listCommits(key, sha, { limit: 1 });
  return result.commits[0];
}

export async function readTree(deps: ApiDeps, key: string, sha: string) {
  return deps.enroute.listTree(key, sha);
}
