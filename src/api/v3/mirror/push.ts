import { log } from "../../../lib/logger";
import type {
  MirrorCredentials,
  MirrorRecord,
  MirrorRefChange,
  MirrorRefRejection,
} from "../../../store/types";

import { credentialsForCall, inFlight, isMirrorCredentials, recordRun } from "./state";
import { MAX_RECORDED_REFS, type MirrorDeps, type MirrorOutcome } from "./types";

/**
 * One push (0048): `SyncService.PushToRemote` with this mirror's explicit ref list.
 *
 * The remote is not this repository, so the run has to fail legibly rather than leave a
 * mirror that looks current. A ref Enroute refuses (most often a non-fast-forward while
 * `force` is off) is an outcome, not a call failure: the other refs still landed, and the
 * rejection is what an operator reads to decide whether force is what they actually want.
 */
export async function runPushMirror(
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
