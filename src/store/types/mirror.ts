/** Mirrors (D44): the upstream, the direction, and what the last attempt did. */

import type { Actor } from "./core";

/**
 * How to authenticate to a mirror's upstream (D44).
 *
 * Kept on the record because Enroute stores no remote: every fetch carries the credentials
 * again. Nothing in this shape may reach an API response — `has_credentials` is the only
 * signal a client gets.
 */
export type MirrorCredentials =
  { kind: "basic"; username: string; password: string } | { kind: "bearer"; token: string };

export interface MirrorRefChange {
  ref: string;
  change: "updated" | "deleted";
}

/**
 * One ref a push mirror sends (D44). The list is always explicit: which refs leave a
 * repository is a decision, and a default would make it silently.
 *
 * An empty `source` would mean "delete `destination` on the remote", which is refused:
 * pushing a mirror is about content, not about erasing somebody else's refs.
 */
export interface MirrorRefSpec {
  /** Fully qualified local ref, e.g. `refs/heads/main`. */
  source: string;
  /** Fully qualified ref on the remote; defaults to `source`. */
  destination?: string;
}

/** A ref Enroute refused during a fetch, with its own words (D44: one bad ref is not the whole mirror). */
export interface MirrorRefRejection {
  ref: string;
  message: string;
}

/** One fetch attempt, successful or not. `error` is set only when the call itself failed. */
export interface MirrorRunRecord {
  /** When the attempt started; this is what the interval is measured from. */
  startedAt: number;
  finishedAt: number;
  changes: MirrorRefChange[];
  rejected: MirrorRefRejection[];
  /**
   * Set when the lists below were clipped for the record's size. The fetch answers, and the
   * API's `outcome`, still carry every ref; the JSONL record is rewritten on every run and
   * must not grow with a repository's whole branch list.
   */
  truncated?: boolean;
  /**
   * Why the call failed — unreachable upstream, refused credentials, a refused pack — or,
   * when it did finish, why what it landed is unusable: Enroute's HEAD naming a branch the
   * fetch did not bring leaves every clone empty (0058). Recorded rather than swallowed,
   * because a mirror that cannot reach its upstream, or cannot be cloned, must look broken
   * and not merely old (D44).
   */
  error?: string;
}

/**
 * A mirror (D44). A pull mirror makes the upstream the source of truth for the prefixes
 * it names and makes clients read-only; a push mirror sends an explicit ref list to the
 * upstream and leaves this repository writable. Absent means the repository is ordinary.
 *
 * `direction` is optional so that records written before push mirrors existed keep the
 * only behaviour they could have had: pull.
 */
export interface MirrorRecord {
  /** Smart HTTP git URL, e.g. `https://github.com/acme/widgets.git`. */
  upstream: string;
  /** Absent means pull, which is what every pre-existing record is. */
  direction?: "pull" | "push";
  /** Pull: ref name prefixes to mirror, each starting with `refs/`. Empty for a push mirror. */
  prefixes: string[];
  /** Push: the explicit refs to send. Never empty for a push mirror. */
  refs?: MirrorRefSpec[];
  /**
   * Push: send even when the remote holds commits this repository does not. Off unless an
   * operator set it explicitly, because it is the flag that discards remote history (D44).
   */
  force?: boolean;
  /** Seconds between attempts, measured from the last attempt's start. */
  intervalSeconds: number;
  /** Pull credentials. Still on the record because a fetch needs them per call (D44). */
  credentials?: MirrorCredentials;
  /**
   * Push credentials, encrypted with the deployment's secret key. A write credential to
   * somebody else's server is among the most sensitive values here, so unlike the pull
   * shape it is never stored in plaintext and never leaves in an API response.
   */
  credentialsCiphertext?: string;
  createdBy: Actor;
  createdAt: number;
  updatedAt: number;
  lastRun?: MirrorRunRecord;
  /** Consecutive failed attempts; reset by a success. Legible staleness, not a counter for its own sake. */
  consecutiveFailures?: number;
}
