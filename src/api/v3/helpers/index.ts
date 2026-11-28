/**
 * The API layer's shared vocabulary: dependency injection, access answers, the audited
 * write, repository loading, JSON framing, pagination and the serializers every route uses.
 *
 * The public surface of this barrel is unchanged by the split below the module docs — a
 * route still imports `sendJson` or `loadRepo` from `./helpers`.
 */

export { type ApiContext, type ApiDeps, type ApiEnv } from "./deps";
export {
  type Access,
  accessOf,
  actorFromClaims,
  branchName,
  canAdminister,
  canAdministerAccess,
  canRead,
  canReadAccess,
  canWrite,
  canWriteAccess,
  isAdmin,
  nameOf,
  ownerOf,
} from "./access";
export {
  type MutationAudit,
  auditRequest,
  deleteRelationWithAudit,
  deleteWithAudit,
  putRelationWithAudit,
  putWithAudit,
  putWithAuditInput,
} from "./audit";
export {
  type LoadedRepo,
  loadRepo,
  metaFor,
  newRepositoryMeta,
  runnerRefusal,
  visibilityFromBody,
} from "./repo";
export { apiUrl, avatarUrl, htmlUrl, iso, isoDelivery, nodeId, numericId } from "./format";
export { type JsonCache, labelLookup, newJsonCache, userJson, viewerJson } from "./users";
export {
  type MeasuredPull,
  computePullStats,
  hasCurrentCommitCount,
  hasCurrentStats,
  storePullStats,
} from "./stats";
export { repositoryJson } from "./repository-json";
export {
  UPSTREAM_UNAVAILABLE,
  apiError,
  forbidden,
  notFound,
  scopeDenied,
  sendJson,
  unauthorized,
  unprocessable,
  upstreamUnavailable,
} from "./http";
export { type Page, paginate, pagination, setLink } from "./page";
export { readCommit, readTree, resolveRef } from "./refs";
export { commitMessage, commitTimestamp, identityJson, statusOf } from "./commit";
