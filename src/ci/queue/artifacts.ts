/**
 * Expires artifacts past the retention window: the bytes are removed and the record keeps
 * a date, so a download that 410s can say why instead of vanishing.
 */

import { log } from "../../lib/logger";
import { artifactKey } from "../../store/objects";
import type { RepoStore } from "../../store/types";

export async function pruneArtifacts(store: RepoStore, now: number, days = 30): Promise<number> {
  const cutoff = now - days * 24 * 3600;
  let pruned = 0;

  for (const artifact of await store.artifacts.list()) {
    if (artifact.expiredAt !== undefined || artifact.createdAt > cutoff) continue;
    try {
      // The bytes go first: a record that says "expired" while the object is still there
      // would never be revisited, and the bucket would keep growing in silence.
      await store.objects.delete(artifactKey(store.key, artifact.runId, artifact.file));
    } catch (error) {
      log.warn("could not remove artifact bytes; leaving the record for the next pass", {
        repo: store.key,
        artifact: artifact.file,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
      continue;
    }
    await store.artifacts.put(
      { ...artifact, expiredAt: now, version: artifact.version + 1 },
      artifact.version,
    );
    pruned++;
  }
  return pruned;
}
