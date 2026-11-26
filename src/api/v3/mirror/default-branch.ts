import { log } from "../../../lib/logger";

import { type MirrorDeps } from "./types";

const PREFIX = "refs/heads/";

/** How many fetched branches the message names before it stops listing them. */
const MAX_NAMED_BRANCHES = 8;

export interface BranchAlignment {
  /** The branch the record settled on, when its own default did not exist after a fetch. */
  adopted?: string;
  /** The branch Enroute has to be told, because its HEAD names one this repository lacks. */
  recreate?: string;
  /** Set when no rule can choose a default: one sentence saying why a clone is empty. */
  headMismatch?: string;
}

/**
 * Make the repository's default branch real, on both sides.
 *
 * `adopted` is the branch the record settled on when its own default did not exist after a
 * fetch; `recreate` is the branch Enroute has to be told, which is set when Enroute's own
 * HEAD disagrees with the record — adopting in the record alone leaves `git clone` reading
 * a HEAD that points nowhere. `headMismatch` is the case neither can settle: HEAD names a
 * branch the fetch did not bring and no rule picks one, so the clone stays empty and the
 * reason has to be said out loud rather than inferred from a repository that looks current.
 *
 * Only `main`, `master`, or the single branch the fetch brought are candidates. One branch
 * is a fact about the upstream — a repository with one branch has that branch as its
 * default — but anything wider would rename a repository's default branch because an
 * upstream happened to have a `develop` beside a `trunk`.
 */
export async function alignDefaultBranch(deps: MirrorDeps, key: string): Promise<BranchAlignment> {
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

  const branches = [...heads].map((ref) => ref.slice(PREFIX.length)).sort();

  let adopted: string | undefined;
  if (!heads.has(`${PREFIX}${meta.defaultBranch}`)) {
    const candidate = ["main", "master"].find((branch) => heads.has(`${PREFIX}${branch}`));
    const settle = candidate ?? (branches.length === 1 ? branches[0] : undefined);
    if (settle) {
      try {
        meta = { ...meta, defaultBranch: settle, version: meta.version + 1 };
        await store.repositories.put(meta, meta.version - 1);
        adopted = settle;
        log.info("adopted the fetched default branch", { repo: key, branch: settle });
      } catch (error) {
        log.warn("could not adopt the upstream's default branch", { repo: key, error });
      }
    }
  }

  const settled = adopted ? { adopted } : {};
  const wanted = `${PREFIX}${meta.defaultBranch}`;
  // Recreating for a HEAD that already points at a branch this repository does not have is
  // the same fix, so the test is "does HEAD name an existing branch", not "does it differ".
  // It also has to be this test: a mirror configured as `main` against a `develop` upstream
  // has a record that names the missing branch too, and comparing the two would call that
  // agreement healthy.
  if (heads.has(head)) return settled;

  if (heads.has(wanted)) return { ...settled, recreate: meta.defaultBranch };

  // A single branch is adopted above, so reaching here with one means the store refused the
  // write, which is logged there. No branches at all leaves HEAD on an unborn branch, which
  // is what an empty repository is supposed to look like.
  if (branches.length <= 1) return settled;

  // Reported rather than thrown: the refs landed and that is progress. D44 wants a broken
  // mirror to look broken, and a clone that checks nothing out is broken even though the
  // call succeeded (0058: HEAD is set at creation only, so this side cannot repair it).
  // The sentence is read by whoever runs the mirror, so it names no decision record and no
  // component of the substrate.
  return {
    ...settled,
    headMismatch:
      `${head} is the default this repository was created with, and the fetch did not bring ` +
      `it, so a clone checks nothing out. The fetch brought ${nameBranches(branches)}; none is ` +
      `main or master, so nothing says which the upstream's default is, and the default branch ` +
      `cannot be changed after creation. The refs are here: a repository created with one of ` +
      `those branches as its default would clone.`,
  };
}

function nameBranches(branches: string[]): string {
  const shown = branches.slice(0, MAX_NAMED_BRANCHES).join(", ");
  const rest = branches.length - MAX_NAMED_BRANCHES;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}
