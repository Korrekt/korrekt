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

export {
  MIRROR_TICK_SECONDS,
  type MirrorDeps,
  type MirrorOutcome,
  type MirrorStatus,
} from "./types";
export { mirrorJson, mirrorOf, mirrorPushRefusal } from "./json";
export { parseMirrorInput } from "./parse-pull";
export type { MirrorInput } from "./parse";
export { parsePushMirrorInput } from "./parse-push";
export { type FetchIntoInput, type FetchIntoResult, fetchInto } from "./fetch";
export { isDue, runDueMirrors, runMirror } from "./run";
