/**
 * The Enroute `v1alpha1` client: one object per service call, wired to the gRPC channel.
 *
 * Splitting it by concern keeps the service interface, the `SyncService` mirror shapes and
 * the client itself apart: a fake client in a test implements `EnrouteClient`, and never
 * pays for the channel.
 */

export {
  type FetchFromRemoteInput,
  type PushRefSpec,
  type PushToRemoteInput,
  type RefFetchOutcome,
  type RefFetchStatus,
  type RefPushOutcome,
  type RefPushStatus,
} from "./sync";
export { ObjectTooLargeError, type EnrouteClient, type GetObjectResult } from "./types";
export { createEnrouteClient } from "./create";
