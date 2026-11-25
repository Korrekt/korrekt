import { join } from "node:path";

/** Derives a repository's directory, refusing any key that is not a safe path. */
export function repoDir(dataDir: string, key: string): string {
  const segments = key.split("/");

  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\\") ||
        segment.includes("/"),
    )
  ) {
    throw new Error(`repository key is not a safe path: ${JSON.stringify(key)}`);
  }

  return join(dataDir, ...segments);
}
