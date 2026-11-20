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

import type { EnrouteClient } from "../../enroute/api/client";
import { log } from "../../lib/logger";
import type {
  Actor,
  MirrorCredentials,
  MirrorRecord,
  MirrorRefChange,
  MirrorRefRejection,
  MirrorRunRecord,
  Store,
} from "../../store/types";

/** The timer's period. A mirror's own interval decides whether a tick fetches anything. */
export const MIRROR_TICK_SECONDS = 60;

const DEFAULT_INTERVAL_SECONDS = 900;
const MIN_INTERVAL_SECONDS = 60;
const MAX_INTERVAL_SECONDS = 7 * 24 * 3600;
/** `refs/pull/` is deliberately not here: an upstream can hold more of those than a mirror wants. */
const DEFAULT_PREFIXES = ["refs/heads/", "refs/tags/"];
const MAX_PREFIXES = 20;
/** How many ref names one run keeps in the record; the same run reports all of them. */
const MAX_RECORDED_REFS = 200;

export interface MirrorDeps {
  enroute: EnrouteClient;
  store: Store;
  now: () => number;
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

/**
 * What a client is told when it pushes to a mirrored branch (D44).
 *
 * The alternative is to accept the push and let the next fetch rewind it, which loses those
 * commits with no record of where they went. Naming the upstream is the part that says what
 * to do instead.
 *
 * Exported rather than inlined because the refusal belongs in the authorize hook, beside
 * every other "may this caller write here" answer — see the wiring note in the module.
 */
export function mirrorPushRefusal(upstream: string): string {
  return (
    `This repository is a read-only mirror of ${upstream}.\n` +
    "Push there and the next fetch brings the commit back, or clear the mirror in the\n" +
    "repository settings to make this the source of truth.\n"
  );
}

/**
 * The repositories currently being fetched in this process.
 *
 * Module state, not per-service: the route that triggers a fetch and the timer that does
 * the same thing have to share one answer, and there is exactly one writer process (D12).
 */
const inFlight = new Set<string>();

export function mirrorOf(store: Store, key: string): MirrorRecord | undefined {
  return store.repositories.get(key)?.mirror;
}

/** The public shape of a mirror. Credentials are never part of it (D44). */
export function mirrorJson(key: string, mirror: MirrorRecord): Record<string, unknown> {
  return {
    repository: key,
    upstream: mirror.upstream,
    prefixes: mirror.prefixes,
    interval_seconds: mirror.intervalSeconds,
    has_credentials: mirror.credentials !== undefined,
    created_at: mirror.createdAt,
    updated_at: mirror.updatedAt,
    created_by: mirror.createdBy.login,
    consecutive_failures: mirror.consecutiveFailures ?? 0,
    // The mirror makes the repository read-only for clients, which is worth stating in the
    // state rather than leaving to documentation (D44).
    read_only: true,
    last_run: mirror.lastRun
      ? {
          started_at: mirror.lastRun.startedAt,
          finished_at: mirror.lastRun.finishedAt,
          changes: mirror.lastRun.changes.map((change) => ({
            ref: change.ref,
            change: change.change,
          })),
          rejected: mirror.lastRun.rejected.map((rejection) => ({
            ref: rejection.ref,
            message: rejection.message,
          })),
          truncated: mirror.lastRun.truncated ?? false,
          error: mirror.lastRun.error ?? null,
        }
      : null,
  };
}

export type MirrorInput =
  | { mirror: Omit<MirrorRecord, "lastRun" | "consecutiveFailures"> }
  | { message: string };

/** A check that either produced the value or the sentence explaining the refusal. */
type Parsed<T> = { value: T } | { error: string };

/**
 * What a request asked for, checked. An omitted field keeps what is configured; `null`
 * clears it. That distinction is what lets an operator change the interval without retyping
 * a token nobody can read back.
 */
export function parseMirrorInput(
  body: Record<string, unknown>,
  existing: MirrorRecord | undefined,
  actor: Actor,
  now: number,
): MirrorInput {
  const upstream = parseUpstream(
    body.upstream === undefined ? existing?.upstream : body.upstream,
  );
  if ("error" in upstream) return { message: upstream.error };

  const prefixes = parsePrefixes(
    body.prefixes === undefined ? (existing?.prefixes ?? DEFAULT_PREFIXES) : body.prefixes,
  );
  if ("error" in prefixes) return { message: prefixes.error };

  const interval = parseInterval(
    body.interval_seconds === undefined ? existing?.intervalSeconds : body.interval_seconds,
  );
  if ("error" in interval) return { message: interval.error };

  let credentials: MirrorCredentials | undefined = existing?.credentials;
  if (body.credentials !== undefined) {
    if (body.credentials === null) {
      credentials = undefined;
    } else {
      const parsed = parseCredentials(body.credentials);
      if ("error" in parsed) return { message: parsed.error };
      credentials = parsed.value;
    }
  }

  return {
    mirror: {
      upstream: upstream.value,
      prefixes: prefixes.value,
      intervalSeconds: interval.value,
      ...(credentials ? { credentials } : {}),
      createdBy: existing?.createdBy ?? actor,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    },
  };
}

function parseUpstream(value: unknown): Parsed<string> {
  if (typeof value !== "string" || value.trim() === "") {
    return {
      error: "An upstream URL is required, for example https://github.com/acme/widgets.git.",
    };
  }
  const raw = value.trim();

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      error: "The upstream must be an absolute URL, for example https://github.com/acme/widgets.git.",
    };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { error: "The upstream must be an http(s) URL: Enroute speaks smart HTTP to a remote." };
  }
  if (!url.hostname) return { error: "The upstream URL has no host." };
  // The URL is returned by the API, so a password in it would be a credential we promise
  // never to return. Credentials go in `credentials`, which has its own shape.
  if (url.username || url.password) {
    return {
      error:
        "Put the credentials in the credentials field, not in the upstream URL: " +
        "the URL is returned by the API.",
    };
  }
  return { value: raw };
}

function parsePrefixes(value: unknown): Parsed<string[]> {
  if (!Array.isArray(value)) {
    return { error: `Prefixes must be a list such as ${DEFAULT_PREFIXES.join(", ")}.` };
  }

  const prefixes: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") return { error: "Every prefix must be a string." };
    const prefix = entry.trim().replace(/\s+/g, "");
    // Enroute refuses an empty prefix list and a prefix outside `refs/`, so the same rules
    // hold here: a configuration that can never fetch is refused where it is typed.
    if (!prefix.startsWith("refs/") || prefix.length <= "refs/".length) {
      return { error: `Prefix "${entry}" must start with refs/, for example refs/heads/.` };
    }
    if (prefix.includes("..") || !/^refs\/[A-Za-z0-9._/-]+$/.test(prefix)) {
      return { error: `Prefix "${entry}" is not a valid ref prefix.` };
    }
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }

  if (prefixes.length === 0) {
    return { error: "At least one prefix is required: an empty list would mean every ref." };
  }
  if (prefixes.length > MAX_PREFIXES) return { error: `At most ${MAX_PREFIXES} prefixes.` };
  return { value: prefixes };
}

function parseInterval(value: unknown): Parsed<number> {
  if (value === undefined) return { value: DEFAULT_INTERVAL_SECONDS };
  const seconds = typeof value === "string" ? Number(value) : value;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || !Number.isInteger(seconds)) {
    return { error: "The interval must be a whole number of seconds." };
  }
  if (seconds < MIN_INTERVAL_SECONDS || seconds > MAX_INTERVAL_SECONDS) {
    return {
      error:
        `The interval must be between ${MIN_INTERVAL_SECONDS} seconds and ` +
        `${MAX_INTERVAL_SECONDS} seconds (seven days).`,
    };
  }
  return { value: seconds };
}

function parseCredentials(value: unknown): Parsed<MirrorCredentials> {
  if (typeof value !== "object" || value === null) {
    return { error: "Credentials must be an object." };
  }
  const input = value as Record<string, unknown>;

  if (typeof input.token === "string") {
    if (input.token === "") return { error: "A bearer token cannot be empty." };
    return { value: { kind: "bearer", token: input.token } };
  }

  if (typeof input.password === "string") {
    if (input.password === "") return { error: "A password cannot be empty." };
    const username = typeof input.username === "string" ? input.username : "";
    return { value: { kind: "basic", username, password: input.password } };
  }

  return {
    error: "Credentials are { username, password } for basic auth, or { token } for a bearer token.",
  };
}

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
}

/**
 * One `SyncService.FetchFromRemote`, with Enroute's outcomes classified.
 *
 * Shared by the mirror's timer and the fork's copy (D46), because both are the same
 * operation — "make these refs match that upstream" — and because it makes a retry the same
 * call: Enroute's fetch is idempotent and a second one brings only what is still missing.
 * It throws when the call itself fails or when this client cannot make it; the caller
 * decides what that means (a recorded mirror failure, or a fork that must say it is empty).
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
  // still be there.
  if (input.alignDefaultBranch === false) return { changes, rejected };

  const aligned = await alignDefaultBranch(deps, input.key);
  if (!aligned.recreate) {
    return { changes, rejected, ...(aligned.adopted ? { defaultBranch: aligned.adopted } : {}) };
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

/**
 * One fetch, from wherever it was asked for — the timer or the route (D44: the same code
 * path, so a manual run is never a different kind of run).
 *
 * A second attempt for the same repository while one is in flight is *skipped*, not queued:
 * the next tick is soon enough, and a queue of fetches fetching the same upstream would
 * only write the same refs twice.
 */
export async function runMirror(deps: MirrorDeps, key: string): Promise<MirrorOutcome> {
  const meta = deps.store.repositories.get(key);
  const mirror = meta?.mirror;

  if (!mirror) {
    return { key, status: "not_configured", changes: [], rejected: [] };
  }
  if (inFlight.has(key)) {
    return { key, status: "busy", changes: [], rejected: [] };
  }

  const fetchFromRemote = deps.enroute.fetchFromRemote;
  if (!fetchFromRemote) {
    const startedAt = deps.now();
    const error = "this Enroute client cannot fetch from a remote";
    recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt: startedAt,
      changes: [],
      rejected: [],
      error,
    });
    return {
      key,
      status: "failed",
      changes: [],
      rejected: [],
      error,
      startedAt,
      finishedAt: startedAt,
    };
  }

  inFlight.add(key);
  const startedAt = deps.now();

  try {
    const fetched = await fetchInto(deps, {
      key,
      upstream: mirror.upstream,
      prefixes: mirror.prefixes,
      ...(mirror.credentials ? { credentials: mirror.credentials } : {}),
    });

    const { changes, rejected, defaultBranch } = fetched;

    const finishedAt = deps.now();
    const oversized = changes.length > MAX_RECORDED_REFS || rejected.length > MAX_RECORDED_REFS;
    recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt,
      changes: changes.slice(0, MAX_RECORDED_REFS),
      rejected: rejected.slice(0, MAX_RECORDED_REFS),
      ...(oversized ? { truncated: true } : {}),
    });

    if (rejected.length > 0) {
      log.warn("mirror left refs behind", {
        repo: key,
        upstream: mirror.upstream,
        rejected: rejected.length,
      });
    }

    return {
      key,
      status: "ok",
      changes,
      rejected,
      startedAt,
      finishedAt,
      ...(defaultBranch ? { defaultBranch } : {}),
    };
  } catch (error) {
    const finishedAt = deps.now();
    const message = error instanceof Error ? error.message : String(error);
    recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt,
      changes: [],
      rejected: [],
      error: message,
    });
    // Recorded, and logged: a fetch that cannot reach its upstream is a broken mirror, and
    // it must not look like one that merely has not run yet.
    log.error("mirror fetch failed", { repo: key, upstream: mirror.upstream, error: message });
    return {
      key,
      status: "failed",
      changes: [],
      rejected: [],
      error: message,
      startedAt,
      finishedAt,
    };
  } finally {
    inFlight.delete(key);
  }
}

/** Enroute takes one credential shape per call; the record keeps the variant. */
function credentialsForCall(
  credentials: MirrorCredentials,
): { username: string; password: string } | { token: string } {
  if (credentials.kind === "bearer") return { token: credentials.token };
  return { username: credentials.username, password: credentials.password };
}

/**
 * The timer's pass: every mirror whose interval has elapsed, one at a time.
 *
 * Sequential rather than parallel: one upstream host should not receive N simultaneous
 * clones from us, and the store is written by one process in the order the runs finish.
 */
export async function runDueMirrors(deps: MirrorDeps): Promise<MirrorOutcome[]> {
  const now = deps.now();
  const outcomes: MirrorOutcome[] = [];

  for (const meta of deps.store.repositories.list()) {
    const mirror = meta.mirror;
    if (!mirror || !isDue(mirror, now)) continue;
    outcomes.push(await runMirror(deps, meta.key));
  }

  return outcomes;
}

/**
 * A configured mirror is due immediately, so setting one and waiting a minute beats setting
 * one and guessing whether it works.
 */
export function isDue(mirror: MirrorRecord, now: number): boolean {
  return now >= (mirror.lastRun?.startedAt ?? 0) + mirror.intervalSeconds;
}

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
async function alignDefaultBranch(
  deps: MirrorDeps,
  key: string,
): Promise<{ adopted?: string; recreate?: string }> {
  const store = deps.store;
  let meta = store.repositories.get(key);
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
        store.repositories.put(meta, meta.version - 1);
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

function recordRun(
  store: Store,
  key: string,
  upstream: string,
  run: MirrorRunRecord,
): void {
  const current = store.repositories.get(key);
  // The mirror is gone or now points somewhere else: a run that started under the old
  // configuration must not resurrect it or report results against the new upstream.
  if (!current?.mirror || current.mirror.upstream !== upstream) return;

  const next = {
    ...current,
    // `updatedAt` is deliberately untouched: it is when the repository last changed as a
    // project, and a fetch is not a person editing anything.
    version: current.version + 1,
    mirror: {
      ...current.mirror,
      lastRun: run,
      consecutiveFailures: run.error ? (current.mirror.consecutiveFailures ?? 0) + 1 : 0,
    },
  };

  try {
    store.repositories.put(next, current.version);
  } catch (error) {
    // The refs are already as the upstream has them; failing the caller over the run facts
    // would report the fetch as failed when it was not.
    log.warn("could not record a mirror run", { repo: key, error });
  }
}
