import type { EnrouteClient } from "../../../enroute/api/client";
import type { MirrorRefChange, MirrorRefRejection, Store } from "../../../store/types";

/**
 * Pull mirroring (D44).
 *
 * Enroute's `SyncService.FetchFromRemote` makes local refs match an upstream and runs no
 * hooks, so it is not an untrusted write: it is an administrative action this module
 * performs after the caller has been checked, and it is recorded like any other. Everything
 * the decision requires that Enroute does not do lives here — who may configure a mirror,
 * the copy that refuses a client's push, one in-flight fetch per repository, and the run
 * facts an operator reads to tell "current" from "stale".
 */
/** The timer's period. A mirror's own interval decides whether a tick fetches anything. */

export const MIRROR_TICK_SECONDS = 60;

export interface MirrorDeps {
  enroute: EnrouteClient;
  store: Store;
  now: () => number;
  /**
   * Opens a push mirror's encrypted credential (0048). Absent means push mirrors cannot
   * run at all, which is reported as a failed run rather than attempted without auth.
   */
  openCredential?: (ciphertext: string) => Promise<string | undefined>;
}

export type MirrorStatus = "ok" | "failed" | "busy" | "not_configured";

export interface MirrorOutcome {
  key: string;
  status: MirrorStatus;
  changes: MirrorRefChange[];
  rejected: MirrorRefRejection[];
  /** Set for `failed`: the reason the call itself did not finish. */
  error?: string;
  /** The default branch the fetch adopted, when the repository's own did not exist. */
  defaultBranch?: string;
  startedAt?: number;
  finishedAt?: number;
}

export const DEFAULT_INTERVAL_SECONDS = 900;

export const MIN_INTERVAL_SECONDS = 60;

export const MAX_INTERVAL_SECONDS = 7 * 24 * 3600;

/** `refs/pull/` is deliberately not here: an upstream can hold more of those than a mirror wants. */
export const DEFAULT_PREFIXES = ["refs/heads/", "refs/tags/"];

export const MAX_PREFIXES = 20;

/** A ref list long enough for every branch a small forge has, short enough to read. */
export const MAX_PUSH_REFS = 50;

/** How many ref names one run keeps in the record; the same run reports all of them. */
export const MAX_RECORDED_REFS = 200;
