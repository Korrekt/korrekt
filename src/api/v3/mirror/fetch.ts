import type { MirrorCredentials, MirrorRefChange, MirrorRefRejection } from "../../../store/types";

import { alignDefaultBranch } from "./default-branch";
import { credentialsForCall } from "./state";
import { type MirrorDeps } from "./types";

export interface FetchIntoInput {
  /** The repository the refs land in. */
  key: string;
  upstream: string;
  prefixes: string[];
  credentials?: MirrorCredentials;
}

export interface FetchIntoResult {
  changes: MirrorRefChange[];
  rejected: MirrorRefRejection[];
  /** The default branch adopted, when the repository's own does not exist here. */
  defaultBranch?: string;
  /**
   * Set when the refs landed but Enroute's HEAD names a branch the fetch did not bring and
   * no rule can choose one: the clone checks nothing out, and this says why and what to do.
   */
  headMismatch?: string;
}

/**
 * One `SyncService.FetchFromRemote`, with Enroute's outcomes classified.
 *
 * "Make these refs match that upstream", and a retry is the same call: Enroute's fetch is
 * idempotent and a second one brings only what is still missing. It throws when the call
 * itself fails or when this client cannot make it; the caller decides what that means.
 */
export async function fetchInto(
  deps: MirrorDeps,
  input: FetchIntoInput & { alignDefaultBranch?: boolean },
): Promise<FetchIntoResult> {
  const fetchFromRemote = deps.enroute.fetchFromRemote;
  if (!fetchFromRemote) throw new Error("this Enroute client cannot fetch from a remote");

  const outcomes = await fetchFromRemote.call(deps.enroute, {
    key: input.key,
    upstream: input.upstream,
    prefixes: input.prefixes,
    ...(input.credentials ? { credentials: credentialsForCall(input.credentials) } : {}),
  });

  const changes: MirrorRefChange[] = [];
  const rejected: MirrorRefRejection[] = [];

  for (const outcome of outcomes) {
    if (outcome.status === "STATUS_UPDATED") {
      changes.push({ ref: outcome.ref, change: "updated" });
    } else if (outcome.status === "STATUS_DELETED") {
      changes.push({ ref: outcome.ref, change: "deleted" });
    } else if (outcome.status === "STATUS_REJECTED") {
      // D44: one refused ref must not fail the fetch. Enroute has already landed the
      // rest; reporting this one is what stops it going unnoticed forever.
      rejected.push({ ref: outcome.ref, message: outcome.message ?? "refused" });
    }
  }

  // Enroute's fetch does not change the default branch, and a repository created as
  // `main` mirroring an upstream that has only `master` would otherwise be unusable: the
  // clone finds HEAD pointing at a ref that does not exist. Checked against the refs rather
  // than this pass's changes, because a second fetch changes nothing and the problem would
  // still be there. When nothing settles the default, the fetch still succeeds and carries
  // the reason instead, so the run record can say why the clone is empty.
  if (input.alignDefaultBranch === false) return { changes, rejected };

  const aligned = await alignDefaultBranch(deps, input.key);
  if (!aligned.recreate) {
    return {
      changes,
      rejected,
      ...(aligned.adopted ? { defaultBranch: aligned.adopted } : {}),
      ...(aligned.headMismatch ? { headMismatch: aligned.headMismatch } : {}),
    };
  }

  // Enroute reads a default branch only when the create that made the repository names it,
  // and there is no call to change it afterwards, so adopting a branch in Korrekt's record
  // is not enough: `git clone` still reads Enroute's HEAD, warns "remote HEAD refers to a
  // nonexistent ref" and checks nothing out. The only way to move HEAD is to create the
  // repository again. That is safe here and only here: a mirrored repository is read-only
  // for clients (D44), so everything in it is something the upstream brings back.
  await deps.enroute.deleteRepository(input.key);
  await deps.enroute.createRepository({
    key: input.key,
    defaultBranch: `refs/heads/${aligned.recreate}`,
  });

  const refetched = await fetchInto(deps, { ...input, alignDefaultBranch: false });
  return {
    changes: refetched.changes,
    rejected: refetched.rejected,
    defaultBranch: aligned.recreate,
  };
}
