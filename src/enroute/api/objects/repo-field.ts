import { encodeRepoKey } from "../common";

/** The `repo` field every request starts with, for callers building one. */
export function repoField(key: string): Uint8Array {
  return encodeRepoKey(key).finish();
}
