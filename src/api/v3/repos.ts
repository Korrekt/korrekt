import type { Hono } from "hono";

import { EnrouteError } from "../../enroute/grpc/status";
import {
  accessOf,
  actorFromClaims,
  apiError,
  UPSTREAM_UNAVAILABLE,
  auditRequest,
  deleteWithAudit,
  putWithAudit,
  putWithAuditInput,
  canRead,
  canWrite,
  forbidden,
  loadRepo,
  metaFor,
  newRepositoryMeta,
  notFound,
  ownerOf,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  unprocessable,
  visibilityFromBody,
  type Access,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import type { EnrouteRepository } from "../../enroute/api/repository";
import type { TokenClaims } from "../../enroute/hooks/token";
import { clientIp, clientUserAgent } from "../../lib/audit";
import {
  isVisibility,
  visibilityOf,
  type RepositoryMeta,
  type Visibility,
} from "../../store/types";
import { removeRepositoryDirectory } from "../../store/store";
import {
  mirrorJson,
  mirrorOf,
  parseMirrorInput,
  parsePushMirrorInput,
  runMirror,
  type MirrorDeps,
} from "./mirror";
import { log } from "../../lib/logger";

async function readJson(
  c: Parameters<typeof apiError>[0],
): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** What a visibility write stores: the ladder, and the boolean a rollback would read. */
function withVisibility(visibility: Visibility): Pick<RepositoryMeta, "visibility" | "private"> {
  return { visibility, private: visibility !== "public" };
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function listRepositoriesFor(
  c: Parameters<typeof apiError>[0],
  deps: ApiDeps,
  ownerFilter?: string,
  options: { publicOnly?: boolean } = {},
): Promise<Response> {
  const claims = c.get("claims");
  // An unknown value is not an empty list: GitHub's clients send `all|public|private`,
  // and a typo should read as "no filter" rather than as "nothing is visible".
  const asked = c.req.query("visibility");
  const visibility = isVisibility(asked) || asked === "all" ? asked : "all";
  const sort = c.req.query("sort") ?? "updated";
  const direction = c.req.query("direction") === "asc" ? 1 : -1;
  // Resolved once per request. `repositoryJson` would otherwise resolve it again for
  // every repository, which reads the group rosters once per row (performance.md).
  const access = await accessOf(c);

  // The page is what gets JSON. Building a document for every repository — with its
  // counts and owner — to then keep a hundred of them made this route's cost follow the
  // repository count instead of the page size.
  const items: Array<{ meta: RepositoryMeta; repo: EnrouteRepository; sortKey: string }> = [];

  for (const key of deps.registry.keys()) {
    if (ownerFilter && ownerOf(key) !== ownerFilter) continue;

    let repo;
    try {
      repo = await deps.enroute.getRepository(key);
    } catch (error) {
      // A repository deleted between the registry refresh and this read.
      if (error instanceof EnrouteError && error.code === 5) continue;
      throw error;
    }

    const meta = await metaFor(deps, key, repo, claims);
    if (!canRead(access, key, meta)) continue;
    const state = visibilityOf(meta);
    if (options.publicOnly && state !== "public") continue;
    // GitHub's filter names public and private; the ladder has two more rungs, and a
    // caller asking for one of them gets exactly that rung rather than a guess.
    if (visibility !== "all" && visibility !== state) continue;

    items.push({
      meta,
      repo,
      sortKey:
        sort === "full_name"
          ? key
          : sort === "created"
            ? String(meta.createdAt)
            : String(repo.lastPush ?? meta.updatedAt),
    });
  }

  items.sort((left, right) =>
    left.sortKey < right.sortKey ? -direction : left.sortKey > right.sortKey ? direction : 0,
  );

  const page = pagination(c);
  setLink(c, items.length, page);
  return sendJson(
    c,
    await Promise.all(
      paginate(items, page).map((item) =>
        repositoryJson(deps, item.meta, item.repo, claims, access),
      ),
    ),
  );
}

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
        message: `Enroute refused the repository: ${error.message}`,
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
async function createRepository(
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

/**
 * The trunk rule every new repository gets: the default branch moves only through a pull
 * request, never by a force-push or a delete.
 */
export async function bootstrapDefaultProtection(
  deps: Pick<ApiDeps, "store">,
  key: string,
  defaultBranch: string,
): Promise<void> {
  const protections = deps.store.repo(key).protections;
  const pattern = `refs/heads/${defaultBranch}`;
  if (await protections.has(pattern)) return;
  await protections.put(
    {
      id: pattern,
      pattern,
      allowDirectPush: false,
      blockForce: true,
      blockDelete: true,
      requiredApprovals: 0,
      dismissStale: true,
      requireUpToDate: true,
      version: 1,
    },
    0,
  );
}

/** `null` means the request is not a set of topics; an empty array is legitimate. */
export function normaliseTopics(input: unknown[]): string[] | null {
  const topics = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string") return null;
    const topic = value.trim().toLowerCase().replace(/\s+/g, "-");
    if (!/^[a-z0-9][a-z0-9-]{0,34}$/.test(topic)) return null;
    topics.add(topic);
  }
  if (topics.size > 20) return null;
  return [...topics].sort();
}

export function registerRepositoryRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // GitHub's public listing. Anonymous callers reach it without a credential, so it can
  // never include a private repository, whatever groups the caller holds.
  api.get("/repositories", (c) => listRepositoriesFor(c, deps, undefined, { publicOnly: true }));

  api.get("/user/repos", (c) => listRepositoriesFor(c, deps));
  api.get("/users/:login/repos", (c) => listRepositoriesFor(c, deps, c.req.param("login")));

  api.post("/user/repos", (c) => createRepository(c, deps, c.get("claims").login));
  api.post("/orgs/:org/repos", (c) => createRepository(c, deps, c.req.param("org")));

  api.get("/repos/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(c, await repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims));
  });

  api.patch("/repos/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const requestedBranch = string(body.default_branch);
    if (requestedBranch && requestedBranch !== loaded.meta.defaultBranch) {
      return unprocessable(
        c,
        "Moving HEAD is not supported: Enroute fixes the default branch at creation.",
      );
    }

    const stored = await deps.store.repositories.has(loaded.key);
    const topics = Array.isArray(body.topics) ? normaliseTopics(body.topics) : undefined;
    if (topics === null) {
      return unprocessable(
        c,
        "A topic is 1-35 characters of lowercase letters, digits and hyphens, and a repository has at most 20.",
      );
    }
    const updated: RepositoryMeta = {
      ...loaded.meta,
      description: string(body.description) ?? loaded.meta.description,
      homepage: string(body.homepage) ?? loaded.meta.homepage ?? "",
      ...(topics ? { topics } : {}),
      ...withVisibility(visibilityFromBody(body, visibilityOf(loaded.meta))),
      archived: boolean(body.archived, loaded.meta.archived),
      updatedAt: deps.now(),
      version: loaded.meta.version + 1,
    };

    await deps.store.repositories.put(updated, stored ? loaded.meta.version : 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "repository",
      action: "edited",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
    });
    await auditRequest(c, deps, {
      action: "repo.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: {
        visibility: visibilityOf(updated),
        archived: updated.archived,
        // The field keeps its name so a reader of the log keeps working; the value is now
        // the state rather than a boolean.
        visibility_changed: visibilityOf(updated) !== visibilityOf(loaded.meta),
        archived_changed: updated.archived !== loaded.meta.archived,
      },
    });
    return sendJson(c, await repositoryJson(deps, updated, loaded.repo, loaded.claims));
  });

  /**
   * `gh repo edit --add-topic` reads the current list, merges, then writes: the GET is not
   * optional, and its absence is a 404 that looks like "topics do not exist here".
   */
  api.get("/repos/:owner/:repo/topics", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(c, { names: loaded.meta.topics ?? [] });
  });

  /** `gh repo edit --add-topic` and friends go through the dedicated route. */
  api.put("/repos/:owner/:repo/topics", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    const topics = normaliseTopics(Array.isArray(body.names) ? body.names : []);
    if (topics === null) {
      return unprocessable(
        c,
        "A topic is 1-35 characters of lowercase letters, digits and hyphens, and a repository has at most 20.",
      );
    }

    const stored = await deps.store.repositories.has(loaded.key);
    // The change and its record in one transaction (0038).
    await putWithAudit(
      c,
      deps,
      deps.store.repositories,
      {
        ...loaded.meta,
        topics,
        updatedAt: deps.now(),
        version: loaded.meta.version + 1,
      },
      stored ? loaded.meta.version : 0,
      {
        action: "repo.update",
        claims: loaded.claims,
        scope: loaded.key,
        target: loaded.key,
        detail: { topics: topics.length },
      },
    );
    return sendJson(c, { names: topics });
  });

  /**
   * Pull mirroring (D44).
   *
   * Setting a mirror is a repository setting like branch protection, so it takes the same
   * write check; the fetch itself is an administrative action Korrekt performs, which is why
   * it is audited here and refused at the hook for clients — never something a push triggers.
   */
  const mirrorDeps: MirrorDeps = {
    enroute: deps.enroute,
    store: deps.store,
    now: deps.now,
    ...(deps.webhooks
      ? { openCredential: (ciphertext) => deps.webhooks!.openMirrorCredential(ciphertext) }
      : {}),
  };

  api.get("/repos/:owner/:repo/mirror", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const mirror = loaded.meta.mirror;
    if (!mirror) return notFound(c, "This repository is not mirrored.");
    return sendJson(c, mirrorJson(loaded.key, mirror));
  });

  api.put("/repos/:owner/:repo/mirror", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const existing = loaded.meta.mirror;
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const direction = body.direction ?? existing?.direction ?? "pull";
    if (direction !== "pull" && direction !== "push") {
      return unprocessable(c, 'direction must be "pull" or "push".');
    }
    const parsed =
      direction === "push"
        ? await parsePushMirrorInput(
            body,
            existing,
            actor,
            deps.now(),
            deps.webhooks
              ? (plaintext) => deps.webhooks!.sealMirrorCredential(plaintext)
              : undefined,
          )
        : parseMirrorInput(body, existing, actor, deps.now());
    if ("message" in parsed) return unprocessable(c, parsed.message);

    // Run facts describe one upstream, so pointing at a different one drops them: a
    // "last run" against somewhere else would read as current when it is not.
    const keepRun = existing?.upstream === parsed.mirror.upstream ? existing : undefined;
    const stored = await deps.store.repositories.has(loaded.key);
    const meta: RepositoryMeta = {
      ...loaded.meta,
      mirror: {
        ...parsed.mirror,
        ...(keepRun?.lastRun ? { lastRun: keepRun.lastRun } : {}),
        ...(keepRun?.consecutiveFailures !== undefined
          ? { consecutiveFailures: keepRun.consecutiveFailures }
          : {}),
      },
      // Not `updatedAt`: an admin changing where a repository mirrors from is not the
      // repository changing as a project, and it must not reorder "recently updated".
      version: loaded.meta.version + 1,
    };
    await deps.store.repositories.put(meta, stored ? loaded.meta.version : 0);

    await auditRequest(c, deps, {
      action: "mirror.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      // Never the credential itself: the audit log is not a place to keep one.
      detail: {
        upstream: meta.mirror!.upstream,
        direction: meta.mirror!.direction ?? "pull",
        prefixes: meta.mirror!.prefixes.length,
        refs: (meta.mirror!.refs ?? []).length,
        force: meta.mirror!.force === true,
        interval_seconds: meta.mirror!.intervalSeconds,
        credentials:
          meta.mirror!.credentials !== undefined ||
          meta.mirror!.credentialsCiphertext !== undefined,
      },
    });
    return sendJson(c, mirrorJson(loaded.key, meta.mirror!));
  });

  api.delete("/repos/:owner/:repo/mirror", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const existing = loaded.meta.mirror;
    if (!existing) return notFound(c, "This repository is not mirrored.");

    // Destructured away rather than set to undefined: the projection round-trips through
    // JSONL, and an explicit null would come back as a mirror with no upstream.
    const { mirror: _cleared, ...rest } = loaded.meta;
    const stored = await deps.store.repositories.has(loaded.key);
    await deps.store.repositories.put(
      { ...rest, version: loaded.meta.version + 1 },
      stored ? loaded.meta.version : 0,
    );

    await auditRequest(c, deps, {
      action: "mirror.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: { upstream: existing.upstream, cleared: true },
    });
    return c.body(null, 204);
  });

  api.post("/repos/:owner/:repo/mirror/fetch", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const mirror = loaded.meta.mirror;
    if (!mirror) {
      return apiError(c, 409, "This repository is not mirrored, so there is nothing to fetch.");
    }
    if ((mirror.direction ?? "pull") === "push") {
      return apiError(
        c,
        409,
        "This is a push mirror; it sends its refs to the upstream rather than fetching.",
      );
    }

    const outcome = await runMirror(mirrorDeps, loaded.key);

    await auditRequest(c, deps, {
      action: "mirror.fetch",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: {
        upstream: mirror.upstream,
        status: outcome.status,
        changed: outcome.changes.length,
        rejected: outcome.rejected.length,
      },
    });

    if (outcome.status === "busy") {
      return apiError(
        c,
        409,
        `A fetch from ${mirror.upstream} is already running for this repository.`,
      );
    }
    if (outcome.status === "failed") {
      // The failure is on the record too; the status is so a client that ran this on purpose
      // does not have to parse the body to learn it failed.
      return apiError(
        c,
        UPSTREAM_UNAVAILABLE,
        `The fetch from ${mirror.upstream} failed: ${outcome.error ?? "unknown reason"}`,
        { mirror: mirrorJson(loaded.key, (await mirrorOf(deps.store, loaded.key)) ?? mirror) },
      );
    }

    const state = (await mirrorOf(deps.store, loaded.key)) ?? mirror;
    return sendJson(c, {
      ...mirrorJson(loaded.key, state),
      outcome: {
        status: outcome.status,
        changed: outcome.changes,
        rejected: outcome.rejected,
        // Present only when the fetch had to point the repository at the upstream's
        // default branch; a client watching a new mirror wants to know (D44).
        ...(outcome.defaultBranch ? { default_branch: outcome.defaultBranch } : {}),
      },
    });
  });

  api.post("/repos/:owner/:repo/mirror/push", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const mirror = loaded.meta.mirror;
    if (!mirror) {
      return apiError(c, 409, "This repository is not mirrored, so there is nothing to push.");
    }
    if ((mirror.direction ?? "pull") !== "push") {
      return apiError(c, 409, "This is a pull mirror; it never writes to its upstream.");
    }

    const outcome = await runMirror(mirrorDeps, loaded.key);

    await auditRequest(c, deps, {
      action: "mirror.push",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: {
        upstream: mirror.upstream,
        status: outcome.status,
        changed: outcome.changes.length,
        rejected: outcome.rejected.length,
        force: mirror.force === true,
      },
    });

    if (outcome.status === "busy") {
      return apiError(
        c,
        409,
        `A push to ${mirror.upstream} is already running for this repository.`,
      );
    }
    if (outcome.status === "failed") {
      return apiError(
        c,
        UPSTREAM_UNAVAILABLE,
        `The push to ${mirror.upstream} failed: ${outcome.error ?? "unknown reason"}`,
        { mirror: mirrorJson(loaded.key, (await mirrorOf(deps.store, loaded.key)) ?? mirror) },
      );
    }

    const state = (await mirrorOf(deps.store, loaded.key)) ?? mirror;
    return sendJson(c, {
      ...mirrorJson(loaded.key, state),
      outcome: {
        status: outcome.status,
        changed: outcome.changes,
        rejected: outcome.rejected,
      },
    });
  });

  api.delete("/repos/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "repository",
      action: "deleted",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
    });
    await deps.enroute.deleteRepository(loaded.key);
    if (await deps.store.repositories.has(loaded.key)) {
      // The record leaves with its own deletion in one write (0038), so a repository
      // cannot disappear without the log saying who removed it.
      await deleteWithAudit(c, deps, deps.store.repositories, loaded.key, loaded.meta.version, {
        action: "repo.delete",
        claims: loaded.claims,
        scope: loaded.key,
        target: loaded.key,
        detail: { visibility: visibilityOf(loaded.meta) },
      });
    }
    // Only after the record is gone: a directory removed while its meta still names the
    // repository would leave a repository that half exists, and the projection would
    // rebuild from logs that are no longer there.
    try {
      removeRepositoryDirectory(deps.store, loaded.key);
    } catch (error) {
      // Every client already sees it as deleted; a leftover directory is housekeeping,
      // and failing the request over it would make `gh repo delete` look broken.
      log.warn("could not remove repository directory", { repo: loaded.key, error });
    }
    try {
      // 0024: the assets and artifacts of a deleted repository are objects, and nothing
      // else refers to them, so the prefix goes too. The disk backend removes the same
      // directory here that the call above just removed; the second is harmless.
      await deps.store.objects.deletePrefix(`${loaded.key}/`);
    } catch (error) {
      log.warn("could not remove repository objects", { repo: loaded.key, error });
    }
    deps.registry.noteDeleted(loaded.key);

    return c.body(null, 204);
  });
}
