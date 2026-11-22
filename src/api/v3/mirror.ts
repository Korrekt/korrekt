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
  MirrorRefSpec,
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
/** A ref list long enough for every branch a small forge has, short enough to read. */
const MAX_PUSH_REFS = 50;
/** How many ref names one run keeps in the record; the same run reports all of them. */
const MAX_RECORDED_REFS = 200;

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

export async function mirrorOf(store: Store, key: string): Promise<MirrorRecord | undefined> {
  return (await store.repositories.get(key))?.mirror;
}

/** The public shape of a mirror. Credentials are never part of it (D44). */
export function mirrorJson(key: string, mirror: MirrorRecord): Record<string, unknown> {
  const direction = mirror.direction ?? "pull";
  return {
    repository: key,
    upstream: mirror.upstream,
    direction,
    prefixes: mirror.prefixes,
    // Explicit even for a pull mirror, so a client reading the shape does not have to
    // guess what an absent list means. The objects are what the put accepts back.
    refs: (mirror.refs ?? []).map((ref) => ({
      source: ref.source,
      destination: ref.destination ?? ref.source,
    })),
    force: mirror.force === true,
    interval_seconds: mirror.intervalSeconds,
    has_credentials: mirror.credentials !== undefined || mirror.credentialsCiphertext !== undefined,
    created_at: mirror.createdAt,
    updated_at: mirror.updatedAt,
    created_by: mirror.createdBy.login,
    consecutive_failures: mirror.consecutiveFailures ?? 0,
    // A pull mirror makes the repository read-only for clients, which is worth stating in
    // the state rather than leaving to documentation (D44). A push mirror leaves this
    // repository writable: it is the source of truth.
    read_only: direction === "pull",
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
  { mirror: Omit<MirrorRecord, "lastRun" | "consecutiveFailures"> } | { message: string };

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
  if (existing?.direction === "push") {
    return {
      message:
        "This repository has a push mirror. Remove it before configuring a pull mirror: " +
        "changing direction in place would invert which side is the source of truth.",
    };
  }
  if (body.direction !== undefined && body.direction !== "pull") {
    return { message: 'direction must be "pull" or "push".' };
  }
  if (body.refs !== undefined) {
    return {
      message:
        "refs describes a push mirror. Set direction to push, or omit refs: a pull " +
        "mirror names prefixes.",
    };
  }
  if (body.force !== undefined) {
    return {
      message:
        "force describes a push mirror. A pull mirror never overwrites the upstream, so " +
        "the setting would do nothing.",
    };
  }

  const upstream = parseUpstream(body.upstream === undefined ? existing?.upstream : body.upstream);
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
      error:
        "The upstream must be an absolute URL, for example https://github.com/acme/widgets.git.",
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
    error:
      "Credentials are { username, password } for basic auth, or { token } for a bearer token.",
  };
}

/**
 * A push mirror's configuration (0048).
 *
 * Sealing is asynchronous, so this parser is too. Everything destructive is refused
 * rather than accepted and normalised: a direction change in place, a ref list that is
 * absent or names a wildcard, a source that would delete a remote ref, and `force`
 * without an explicit acknowledgement.
 */
export async function parsePushMirrorInput(
  body: Record<string, unknown>,
  existing: MirrorRecord | undefined,
  actor: Actor,
  now: number,
  seal?: (plaintext: string) => Promise<string | undefined>,
): Promise<MirrorInput> {
  if (existing && (existing.direction ?? "pull") !== "push") {
    return {
      message:
        "This repository already has a pull mirror. Remove it before configuring a push " +
        "mirror: changing direction in place would silently invert which side is the " +
        "source of truth.",
    };
  }
  if (body.direction !== undefined && body.direction !== "push") {
    return { message: 'direction must be "push" for this configuration.' };
  }
  if (
    body.prefixes !== undefined &&
    body.prefixes !== null &&
    !(Array.isArray(body.prefixes) && body.prefixes.length === 0)
  ) {
    return {
      message:
        "A push mirror names refs, not prefixes: prefixes would select a moving set of " +
        "refs, and what leaves this repository must be explicit.",
    };
  }

  const upstream = parseUpstream(body.upstream === undefined ? existing?.upstream : body.upstream);
  if ("error" in upstream) return { message: upstream.error };

  const refs = parsePushRefs(body.refs === undefined ? existing?.refs : body.refs);
  if ("error" in refs) return { message: refs.error };

  const interval = parseInterval(
    body.interval_seconds === undefined ? existing?.intervalSeconds : body.interval_seconds,
  );
  if ("error" in interval) return { message: interval.error };

  let force = existing?.force === true;
  if (body.force !== undefined) {
    if (typeof body.force !== "boolean") {
      return { message: "force must be true or false." };
    }
    force = body.force;
    // Turning force on discards whatever only the remote holds. A field that is easy to
    // send by accident must not be the only thing standing between a mirror and that.
    if (force && body.acknowledge_force !== true) {
      return {
        message:
          "force discards commits the remote holds and this repository does not. Send " +
          "acknowledge_force: true with force: true to confirm.",
      };
    }
  }

  let credentialsCiphertext: string | undefined = existing?.credentialsCiphertext;
  if (body.credentials !== undefined) {
    if (body.credentials === null) {
      credentialsCiphertext = undefined;
    } else {
      const parsed = parseCredentials(body.credentials);
      if ("error" in parsed) return { message: parsed.error };
      if (!seal) {
        return {
          message:
            "Credential encryption is not configured, so a push-mirror credential " +
            "cannot be stored. Refusing rather than keeping it in plaintext.",
        };
      }
      const sealed = await seal(JSON.stringify(parsed.value));
      if (!sealed) {
        return {
          message:
            "Credential encryption is not configured, so a push-mirror credential " +
            "cannot be stored. Refusing rather than keeping it in plaintext.",
        };
      }
      credentialsCiphertext = sealed;
    }
  }

  return {
    mirror: {
      upstream: upstream.value,
      direction: "push",
      prefixes: [],
      refs: refs.value,
      force,
      intervalSeconds: interval.value,
      ...(credentialsCiphertext ? { credentialsCiphertext } : {}),
      createdBy: existing?.createdBy ?? actor,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    },
  };
}

function parsePushRefs(value: unknown): Parsed<MirrorRefSpec[]> {
  if (!Array.isArray(value)) {
    return {
      error: 'A push mirror needs an explicit refs list, for example ["refs/heads/main"].',
    };
  }

  const refs: MirrorRefSpec[] = [];
  const destinations = new Set<string>();

  for (const entry of value) {
    let source: unknown;
    let destination: unknown;
    if (typeof entry === "string") {
      source = entry;
    } else if (typeof entry === "object" && entry !== null) {
      const record = entry as Record<string, unknown>;
      source = record.source;
      destination = record.destination;
    } else {
      return { error: "Every ref must be a name or { source, destination }." };
    }

    if (typeof source !== "string" || source.trim() === "") {
      // An empty source is the contract's delete form. A mirror pushes content.
      return {
        error:
          "A ref needs a source. An empty source would delete a ref on the remote, " +
          "which a mirror configuration may not do.",
      };
    }
    const checkedSource = checkRefName(source, "source");
    if ("error" in checkedSource) return { error: checkedSource.error };

    let checkedDestination = checkedSource.value;
    if (destination !== undefined) {
      if (typeof destination !== "string") {
        return { error: "A destination must be a ref name." };
      }
      const checked = checkRefName(destination, "destination");
      if ("error" in checked) return { error: checked.error };
      checkedDestination = checked.value;
    }

    if (destinations.has(checkedDestination)) {
      return {
        error: `Two refs would move ${checkedDestination}; a destination may appear once.`,
      };
    }
    destinations.add(checkedDestination);
    refs.push({
      source: checkedSource.value,
      ...(checkedDestination !== checkedSource.value ? { destination: checkedDestination } : {}),
    });
  }

  if (refs.length === 0) {
    return { error: "A push mirror needs at least one ref; an empty list pushes nothing." };
  }
  if (refs.length > MAX_PUSH_REFS) {
    return { error: `At most ${MAX_PUSH_REFS} refs.` };
  }
  return { value: refs };
}

function checkRefName(value: string, role: string): Parsed<string> {
  const ref = value.trim();
  if (!ref.startsWith("refs/") || ref.length <= "refs/".length) {
    return {
      error: `The ${role} "${value}" must be fully qualified, for example refs/heads/main.`,
    };
  }
  if (ref.includes("*") || ref.includes("..") || !/^refs\/[A-Za-z0-9._/-]+$/.test(ref)) {
    return { error: `The ${role} "${value}" is not a valid ref name.` };
  }
  return { value: ref };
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
 * One push (0048): `SyncService.PushToRemote` with this mirror's explicit ref list.
 *
 * The remote is not this repository, so the run has to fail legibly rather than leave a
 * mirror that looks current. A ref Enroute refuses (most often a non-fast-forward while
 * `force` is off) is an outcome, not a call failure: the other refs still landed, and the
 * rejection is what an operator reads to decide whether force is what they actually want.
 */
async function runPushMirror(
  deps: MirrorDeps,
  key: string,
  mirror: MirrorRecord,
): Promise<MirrorOutcome> {
  const startedAt = deps.now();
  const pushToRemote = deps.enroute.pushToRemote;

  if (!pushToRemote) {
    return await pushFailed(
      deps,
      key,
      mirror,
      startedAt,
      "this Enroute client cannot push to a remote",
    );
  }
  const refs = mirror.refs ?? [];
  if (refs.length === 0) {
    return await pushFailed(
      deps,
      key,
      mirror,
      startedAt,
      "the push mirror has no refs, so there is nothing to send",
    );
  }

  let credentials: MirrorCredentials | undefined;
  if (mirror.credentialsCiphertext) {
    const plaintext = await deps.openCredential?.(mirror.credentialsCiphertext);
    if (!plaintext) {
      return await pushFailed(
        deps,
        key,
        mirror,
        startedAt,
        "the stored mirror credential could not be decrypted; re-enter it",
      );
    }
    try {
      const parsed: unknown = JSON.parse(plaintext);
      if (!isMirrorCredentials(parsed)) throw new Error("not a credential");
      credentials = parsed;
    } catch {
      return await pushFailed(
        deps,
        key,
        mirror,
        startedAt,
        "the stored mirror credential is not readable; re-enter it",
      );
    }
  }

  inFlight.add(key);
  try {
    const force = mirror.force === true;
    const outcomes = await pushToRemote.call(deps.enroute, {
      key,
      upstream: mirror.upstream,
      refs: refs.map((ref) => ({
        source: ref.source,
        ...(ref.destination !== undefined ? { destination: ref.destination } : {}),
        force,
      })),
      ...(credentials ? { credentials: credentialsForCall(credentials) } : {}),
      atomic: false,
    });

    const changes: MirrorRefChange[] = [];
    const rejected: MirrorRefRejection[] = [];
    for (const outcome of outcomes) {
      if (outcome.status === "STATUS_UPDATED") {
        changes.push({ ref: outcome.destination, change: "updated" });
      } else if (outcome.status === "STATUS_DELETED") {
        changes.push({ ref: outcome.destination, change: "deleted" });
      } else if (outcome.status === "STATUS_REJECTED") {
        rejected.push({
          ref: outcome.destination,
          message: outcome.message ?? "the remote refused the ref",
        });
      }
    }

    const finishedAt = deps.now();
    const oversized = changes.length > MAX_RECORDED_REFS || rejected.length > MAX_RECORDED_REFS;
    await recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt,
      changes: changes.slice(0, MAX_RECORDED_REFS),
      rejected: rejected.slice(0, MAX_RECORDED_REFS),
      ...(oversized ? { truncated: true } : {}),
    });

    if (rejected.length > 0) {
      // A non-fast-forward while force is off is the ordinary, correct outcome of pointing
      // a mirror at a remote somebody else also writes to. Say so rather than burying it.
      log.warn("push mirror left refs behind", {
        repo: key,
        upstream: mirror.upstream,
        rejected: rejected.length,
        force,
      });
    }

    return { key, status: "ok", changes, rejected, startedAt, finishedAt };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const finishedAt = deps.now();
    await recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt,
      changes: [],
      rejected: [],
      error: message,
    });
    log.error("mirror push failed", { repo: key, upstream: mirror.upstream, error: message });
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

async function pushFailed(
  deps: MirrorDeps,
  key: string,
  mirror: MirrorRecord,
  startedAt: number,
  error: string,
): Promise<MirrorOutcome> {
  const finishedAt = deps.now();
  await recordRun(deps.store, key, mirror.upstream, {
    startedAt,
    finishedAt,
    changes: [],
    rejected: [],
    error,
  });
  log.error("mirror push failed", { repo: key, upstream: mirror.upstream, error });
  return { key, status: "failed", changes: [], rejected: [], error, startedAt, finishedAt };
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
  const meta = await deps.store.repositories.get(key);
  const mirror = meta?.mirror;

  if (!mirror) {
    return { key, status: "not_configured", changes: [], rejected: [] };
  }
  if (inFlight.has(key)) {
    return { key, status: "busy", changes: [], rejected: [] };
  }
  if ((mirror.direction ?? "pull") === "push") {
    return runPushMirror(deps, key, mirror);
  }

  const fetchFromRemote = deps.enroute.fetchFromRemote;
  if (!fetchFromRemote) {
    const startedAt = deps.now();
    const error = "this Enroute client cannot fetch from a remote";
    await recordRun(deps.store, key, mirror.upstream, {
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
    await recordRun(deps.store, key, mirror.upstream, {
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
    await recordRun(deps.store, key, mirror.upstream, {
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

function isMirrorCredentials(value: unknown): value is MirrorCredentials {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.kind === "bearer") return typeof record.token === "string" && record.token !== "";
  if (record.kind === "basic") {
    return typeof record.username === "string" && typeof record.password === "string";
  }
  return false;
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

  for (const meta of await deps.store.repositories.list()) {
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

async function recordRun(
  store: Store,
  key: string,
  upstream: string,
  run: MirrorRunRecord,
): Promise<void> {
  const current = await store.repositories.get(key);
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
    await store.repositories.put(next, current.version);
  } catch (error) {
    // The refs are already as the upstream has them; failing the caller over the run facts
    // would report the fetch as failed when it was not.
    log.warn("could not record a mirror run", { repo: key, error });
  }
}
