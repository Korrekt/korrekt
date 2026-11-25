import type { MirrorRecord, Store } from "../../../store/types";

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
