import type { Hono } from "hono";

import { EnrouteError } from "../../../enroute/grpc/status";
import type { TokenClaims } from "../../../enroute/hooks/token";
import { clientIp, clientUserAgent } from "../../../lib/audit";
import { log } from "../../../lib/logger";
import { visibilityOf, type RepositoryMeta } from "../../../store/types";
import type { EnrouteRepository } from "../../../enroute/api/repository";
import {
  accessOf,
  actorFromClaims,
  apiError,
  canWrite,
  forbidden,
  newRepositoryMeta,
  putWithAuditInput,
  repositoryJson,
  sendJson,
  unprocessable,
  visibilityFromBody,
  type Access,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { boolean, bootstrapDefaultProtection, readJson, string, withVisibility } from "./shared";

/**
 * An owner is one namespace: a login or a group key, and a group key may carry dots and
 * underscores (`KEY` in `teams/shared.ts`). One leading alphanumeric is what stops `.` and
 * `..` from matching, while the rest of the class keeps a slash or a query out of a value
 * that becomes a URL path segment and the prefix of a storage key.
 */
export const OWNER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/**
 * The facts a repository creation needs, from either API tier.
 *
 * REST and the GraphQL `createRepository` mutation are two transports over one rule set;
 * this is the seam. The audit facts are request metadata the caller supplies because a
 * GraphQL resolver has no Hono context to read them from — absent rather than invented.
 */
export interface RepositoryCreateRequest {
  owner: string;
  body: Record<string, unknown>;
  claims: TokenClaims;
  access: Access;
  audit: { ip?: string; userAgent?: string };
}

export type RepositoryCreateOutcome =
  | { ok: true; meta: RepositoryMeta; repo: EnrouteRepository }
  | { ok: false; status: 403 | 422; message: string };

/**
 * Create a repository: the one implementation behind both `POST /user/repos` (and its
 * organisation variant) and the GraphQL mutation `gh repo create` sends.
 */
export async function createRepositoryRecord(
  deps: ApiDeps,
  request: RepositoryCreateRequest,
): Promise<RepositoryCreateOutcome> {
  const { owner, body, claims, access } = request;
  // The owner reaches a URL path and a storage key, so it is checked for its shape
  // rather than only encoded by the caller that built the path.
  if (!OWNER.test(owner)) {
    return { ok: false, status: 422, message: "Owner is invalid." };
  }
  const name = string(body.name);
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
    return { ok: false, status: 422, message: "Repository name is invalid." };
  }

  const key = `${owner}/${name}`;
  if (!canWrite(access, key)) {
    return { ok: false, status: 403, message: `You do not have write access to ${owner}.` };
  }

  // A personal repository starts private: `organisation` names a group that owns the key,
  // and a login is not a group (0075). Creating in a group keeps the ladder's default.
  const ownerIsGroup = Boolean(await deps.store.groups.get(owner));
  const defaultVisibility = ownerIsGroup ? "organisation" : "private";

  const defaultBranch = string(body.default_branch) ?? "main";
  if (!/^[A-Za-z0-9._/-]+$/.test(defaultBranch) || defaultBranch.startsWith("/")) {
    return { ok: false, status: 422, message: "Default branch name is invalid." };
  }

  let repo;
  try {
    repo = await deps.enroute.createRepository({
      key,
      defaultBranch: `refs/heads/${defaultBranch}`,
    });
  } catch (error) {
    if (error instanceof EnrouteError) {
      return {
        ok: false,
        status: 422,
        message: `Git storage refused the repository: ${error.message}`,
      };
    }
    throw error;
  }

  const actor = actorFromClaims(claims, deps.publicUrl);
  const now = deps.now();
  const existing = await deps.store.repositories.get(key);
  // One shape for the audit entry in both transports; only the transport facts differ.
  const auditBase = {
    at: now,
    actor: { sub: claims.sub, login: claims.login },
    ...(request.audit.ip ? { ip: request.audit.ip } : {}),
    ...(request.audit.userAgent ? { userAgent: request.audit.userAgent } : {}),
  };
  let meta: RepositoryMeta;

  if (existing) {
    meta = {
      ...existing,
      description: string(body.description) ?? existing.description,
      ...withVisibility(visibilityFromBody(body, visibilityOf(existing))),
      updatedAt: now,
      version: existing.version + 1,
    };
    // The repository row and the record of who created or changed it are one write
    // (0038): a repository that exists with no record of its creation is exactly the
    // state an audit log exists to make impossible.
    await putWithAuditInput(deps, deps.store.repositories, meta, existing.version, {
      ...auditBase,
      action: "repo.update",
      scope: key,
      target: key,
      detail: { visibility: visibilityOf(meta), default_branch: meta.defaultBranch },
    });
  } else {
    meta = newRepositoryMeta({
      key,
      defaultBranch,
      actor,
      now,
      description: string(body.description) ?? "",
      visibility: visibilityFromBody(body, defaultVisibility),
    });
    await putWithAuditInput(deps, deps.store.repositories, meta, 0, {
      ...auditBase,
      action: "repo.create",
      scope: key,
      target: key,
      detail: { visibility: visibilityOf(meta), default_branch: meta.defaultBranch },
    });
  }

  // The first protection rule every repository gets: the trunk can be moved
  // only through a pull request, never by a force-push or a delete.
  await bootstrapDefaultProtection(deps, key, meta.defaultBranch);

  if (boolean(body.auto_init, false)) {
    try {
      const refs = await deps.enroute.listRefs(key);
      if (refs.refs.length === 0) {
        const readme = new TextEncoder().encode(`# ${name}\n`);
        await deps.enroute.createCommit({
          key,
          branch: `refs/heads/${meta.defaultBranch}`,
          expectedOldCommit: { absent: true },
          message: "Initial commit",
          author: {
            name: actor.name ?? actor.login,
            email: actor.email ?? `${actor.login}@localhost`,
          },
          changes: [{ path: "README.md", put: { content: readme } }],
        });
      }
    } catch (error) {
      // The repository exists; an initial commit that could not be made is
      // worth reporting, not worth deleting the repository over.
      log.error("auto_init failed", { repo: key, error });
    }
  }

  deps.registry.noteCreated(key);
  deps.webhooks?.emit({
    repo: key,
    event: "repository",
    action: existing ? "edited" : "created",
    actor,
  });
  return { ok: true, meta, repo };
}

/** The REST transport over `createRepositoryRecord`. */
export async function createRepository(
  c: Parameters<typeof apiError>[0],
  deps: ApiDeps,
  owner: string,
): Promise<Response> {
  const claims = c.get("claims");
  const body = await readJson(c);
  if (!body) return unprocessable(c, "A JSON body is required.");

  const header = (name: string) => c.req.header(name);
  const ip = clientIp({ get: header });
  const userAgent = clientUserAgent({ get: header });
  const outcome = await createRepositoryRecord(deps, {
    owner,
    body,
    claims,
    access: await accessOf(c),
    audit: {
      ...(ip ? { ip } : {}),
      ...(userAgent ? { userAgent } : {}),
    },
  });
  if (!outcome.ok) {
    return outcome.status === 403
      ? forbidden(c, outcome.message)
      : apiError(c, outcome.status, outcome.message);
  }
  return sendJson(c, await repositoryJson(deps, outcome.meta, outcome.repo, claims), 201);
}

export function registerRepositoryCreation(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/user/repos", (c) => createRepository(c, deps, c.get("claims").login));
  api.post("/orgs/:org/repos", (c) => createRepository(c, deps, c.req.param("org")));
}
