import { readFileSync } from "node:fs";

/**
 * The deployment public key, cached once it can be read.
 *
 * Written to be called per request rather than once at boot, because Enroute
 * generates the key into its data volume on the first run with `--hooks`. In
 * compose that happens around the same time the app starts, so a single boot
 * read would race and leave the app permanently without a key.
 */
export function createPublicKeyLoader(path: string): () => string | undefined {
  let cached: string | undefined;

  return () => {
    if (cached !== undefined) return cached;

    try {
      cached = readFileSync(path, "utf8");
      return cached;
    } catch {
      // Not generated yet. Retried on the next call.
      return undefined;
    }
  };
}
