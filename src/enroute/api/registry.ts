import type { EnrouteClient } from "./client";
import { log } from "../../lib/logger";

/**
 * Repository existence for `authorize` (D10).
 *
 * Enroute owns the list (D6); this is a cache, not a second authority. It is
 * refreshed at boot, after a create or delete, and on an interval. A miss after
 * a successful load is a real not-found. If the cache has never loaded, the
 * caller must fail closed: "I cannot check" is not "it does not exist".
 */
export interface RepositoryRegistry {
  ready(): boolean;
  has(key: string): boolean;
  keys(): string[];
  refresh(): Promise<void>;
  start(intervalMs?: number): void;
  stop(): void;
  noteCreated(key: string): void;
  noteDeleted(key: string): void;
  lastError(): string | undefined;
}

export function createRepositoryRegistry(
  client: Pick<EnrouteClient, "listAllRepositories">,
  options: { intervalMs?: number } = {},
): RepositoryRegistry {
  let keys: Set<string> | undefined;
  let error: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight: Promise<void> | undefined;

  async function doRefresh(): Promise<void> {
    if (inFlight) return inFlight;

    inFlight = (async () => {
      try {
        const repositories = await client.listAllRepositories();
        keys = new Set(repositories.map((repository) => repository.key));
        error = undefined;
        log.debug("registry refreshed", { repositories: keys.size });
      } catch (failure) {
        error = (failure as Error).message;
        // Keep the last good set. A transient Enroute outage must not turn
        // every existing repository into a not-found.
        log.error("registry refresh failed", { error });
      } finally {
        inFlight = undefined;
      }
    })();

    return inFlight;
  }

  return {
    ready: () => keys !== undefined,
    has: (key) => keys?.has(key) ?? false,
    keys: () => [...(keys ?? [])],
    refresh: doRefresh,
    start(intervalMs = options.intervalMs ?? 30_000) {
      if (timer) return;
      void doRefresh();
      timer = setInterval(() => void doRefresh(), intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    noteCreated(key) {
      keys?.add(key);
    },
    noteDeleted(key) {
      keys?.delete(key);
    },
    lastError: () => error,
  };
}

/**
 * Every repository key under one owner.
 *
 * Only the fork head resolver asks: `owner:branch` names an owner rather than a repository,
 * and the registry keys are the only place that says which repositories that owner has. A
 * plain function rather than a method, so a test double that answers `keys()` needs nothing
 * new. Case-insensitive, because a login typed in another case still names the same owner.
 */
export function keysOwnedBy(registry: RepositoryRegistry, owner: string): string[] {
  const wanted = owner.toLowerCase();
  return registry
    .keys()
    .filter((key) => (key.split("/")[0] ?? "").toLowerCase() === wanted);
}

/** Exported for the health/readiness route; not used by authorization. */
export function registryAge(registry: RepositoryRegistry): {
  ready: boolean;
  error?: string;
} {
  const error = registry.lastError();
  return { ready: registry.ready(), ...(error ? { error } : {}) };
}
