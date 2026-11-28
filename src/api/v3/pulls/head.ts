import { EnrouteError } from "../../../enroute/grpc/status";
import type { Access } from "../../../policy/access";
import type { TokenClaims } from "../../../enroute/hooks/token";
import type { PullRecord } from "../../../store/types";
import { apiError, canRead, metaFor, nameOf, type ApiDeps, type ApiContext } from "../helpers";

import { branchSha } from "./shared";

/** Where a pull request's head lives, and the commit it points at. */
export interface PullHead {
  repoKey: string;
  ref: string;
  sha: string;
}

export type PullHeadOutcome =
  { ok: true; head: PullHead } | { ok: false; status: number; message: string };

type RepositoryProbe = { ok: true; key: string } | { ok: false; status: number; message: string };

/** A repository the caller may read, or nothing — "missing" and "not yours" answer alike. */
async function probeRepository(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  key: string,
): Promise<boolean> {
  if (!/^[^/\s]+\/[^/\s]+$/.test(key)) return false;

  let repo;
  try {
    repo = await deps.enroute.getRepository(key);
  } catch (error) {
    if (error instanceof EnrouteError && error.code === 5) return false;
    throw error;
  }
  return canRead(access, key, await metaFor(deps, key, repo, claims));
}

/**
 * The repository `owner` in an `owner:branch` head names.
 *
 * `owner/repo` says exactly which repository is meant. A bare `owner` can only mean
 * `owner/<base name>`: there is no fork network to search for another candidate (0049), so a
 * missing repository is refused rather than guessed.
 */
async function headRepository(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  baseKey: string,
  owner: string,
): Promise<RepositoryProbe> {
  // `owner/repo` is explicit. Repository keys are `owner/name` here, so this form says
  // exactly which repository is meant; a bare `owner` cannot.
  if (owner.includes("/")) {
    return (await probeRepository(deps, claims, access, owner))
      ? { ok: true, key: owner }
      : { ok: false, status: 422, message: `The repository ${owner} does not exist.` };
  }

  const sameName = `${owner}/${nameOf(baseKey)}`;
  if (await probeRepository(deps, claims, access, sameName)) return { ok: true, key: sameName };

  return {
    ok: false,
    status: 422,
    message: `There is no repository ${sameName}. Name another repository as ${owner}/<repo>:<branch>.`,
  };
}

/**
 * Resolves the `head` of a pull request, which may name a branch in another repository.
 *
 * Accepted forms: `branch`, `owner:branch` and `owner/repo:branch`. Every branch is resolved
 * against the refs of the repository it names — never against the target's — because another
 * repository's branch is not a ref the target repository has.
 */
export async function resolvePullHead(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  baseKey: string,
  raw: string,
): Promise<PullHeadOutcome> {
  const value = raw.trim();
  const separator = value.indexOf(":");
  const owner = separator === -1 ? "" : value.slice(0, separator).trim();
  const ref = separator === -1 ? value : value.slice(separator + 1).trim();
  if (!ref) return { ok: false, status: 422, message: `"${value}" does not name a branch.` };

  let repoKey = baseKey;
  if (owner) {
    const resolved = await headRepository(deps, claims, access, baseKey, owner);
    if (!resolved.ok) return resolved;
    repoKey = resolved.key;
  }

  const sha = await branchSha(deps, repoKey, ref);
  if (!sha) {
    return {
      ok: false,
      status: 422,
      message:
        repoKey === baseKey
          ? "The head or base branch does not exist."
          : `${repoKey} has no branch ${ref}.`,
    };
  }
  return { ok: true, head: { repoKey, ref, sha } };
}

/**
 * The refusals a new pull request must pass, whichever tier creates it (0115).
 *
 * A head at the base's own commit has nothing to merge, and two branches with no shared
 * history cannot be merged by this repository. Both questions are answerable only inside the
 * target repository, so a head elsewhere skips them exactly as REST does.
 */
export async function pullCreationRefusal(
  deps: ApiDeps,
  key: string,
  headSha: string,
  baseSha: string,
  crossRepository: boolean,
): Promise<string | undefined> {
  if (crossRepository) return undefined;
  if (headSha === baseSha) return "The head branch has no commits the base branch lacks.";
  const bases = await deps.enroute.findMergeBases(key, headSha, baseSha);
  if (bases.exhausted) {
    return "The two branches share no history this repository can vouch for.";
  }
  return undefined;
}

/**
 * The head commit is only readable in the repository that stores it, so a route that diffs or
 * walks it refuses across the boundary instead of asking Enroute for an object it does not
 * have — which would answer a 500 about a missing object.
 */
export function crossRepositoryRefusal(
  c: ApiContext,
  key: string,
  pull: PullRecord,
): Response | undefined {
  if (!pull.headRepo || pull.headRepo === key) return undefined;
  return apiError(
    c,
    422,
    `The head of this pull request is in ${pull.headRepo}; its diff and commits cannot be read through ${key}.`,
  );
}
