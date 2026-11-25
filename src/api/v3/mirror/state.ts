import { log } from "../../../lib/logger";
import type { MirrorCredentials, MirrorRunRecord, Store } from "../../../store/types";

/**
 * The repositories currently being fetched in this process.
 *
 * Module state, not per-service: the route that triggers a fetch and the timer that does
 * the same thing have to share one answer, and there is exactly one writer process (D12).
 */
export const inFlight = new Set<string>();

export function isMirrorCredentials(value: unknown): value is MirrorCredentials {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.kind === "bearer") return typeof record.token === "string" && record.token !== "";
  if (record.kind === "basic") {
    return typeof record.username === "string" && typeof record.password === "string";
  }
  return false;
}

/** Enroute takes one credential shape per call; the record keeps the variant. */
export function credentialsForCall(
  credentials: MirrorCredentials,
): { username: string; password: string } | { token: string } {
  if (credentials.kind === "bearer") return { token: credentials.token };
  return { username: credentials.username, password: credentials.password };
}

export async function recordRun(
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
