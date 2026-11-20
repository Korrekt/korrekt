import type { Hono } from "hono";

import { EnrouteError } from "../../enroute/grpc/status";
import {
  accessOf,
  actorFromClaims,
  apiError,
  apiUrl,
  UPSTREAM_UNAVAILABLE,
  auditRequest,
  canRead,
  canWrite,
  forbidden,
  htmlUrl,
  iso,
  loadRepo,
  metaFor,
  nameOf,
  newRepositoryMeta,
  nodeId,
  notFound,
  numericId,
  ownerOf,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  unprocessable,
  userJson,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import { canFork } from "../../policy/access";
import type { RepositoryMeta } from "../../store/types";
import { removeRepositoryDirectory } from "../../store/store";
import {
  mirrorJson,
  mirrorOf,
  parseMirrorInput,
  runMirror,
  type MirrorDeps,
} from "./mirror";
import { log } from "../../lib/logger";

async function readJson(c: Parameters<typeof apiError>[0]): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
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
  const visibility = c.req.query("visibility") ?? "all";
  const sort = c.req.query("sort") ?? "updated";
  const direction = c.req.query("direction") === "asc" ? 1 : -1;

  const items: Array<{ json: Record<string, unknown>; sortKey: string }> = [];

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

    const meta = metaFor(deps, key, repo, claims);
    if (!canRead(accessOf(c), key, meta)) continue;
    if (options.publicOnly && meta.private) continue;
    if (visibility === "public" && meta.private) continue;
    if (visibility === "private" && !meta.private) continue;

    items.push({
      json: forkJson(deps, meta, repo, claims),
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
  return sendJson(c, paginate(items, page).map((item) => item.json));
}

async function createRepository(
  c: Parameters<typeof apiError>[0],
  deps: ApiDeps,
  owner: string,
): Promise<Response> {
  const claims = c.get("claims");
  const body = await readJson(c);
  if (!body) return unprocessable(c, "A JSON body is required.");

  const name = string(body.name);
  if (!name || !/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
    return unprocessable(c, "Repository name is invalid.");
  }

  const key = `${owner}/${name}`;
  if (!canWrite(accessOf(c), key)) {
    return forbidden(c, `You do not have write access to ${owner}.`);
  }

  const defaultBranch = string(body.default_branch) ?? "main";
  if (!/^[A-Za-z0-9._/-]+$/.test(defaultBranch) || defaultBranch.startsWith("/")) {
    return unprocessable(c, "Default branch name is invalid.");
  }

  let repo;
  try {
    repo = await deps.enroute.createRepository({
      key,
      defaultBranch: `refs/heads/${defaultBranch}`,
    });
  } catch (error) {
    if (error instanceof EnrouteError) {
      return apiError(c, 422, `Enroute refused the repository: ${error.message}`);
    }
    throw error;
  }

  const actor = actorFromClaims(claims, deps.publicUrl);
  const now = deps.now();
  const existing = deps.store.repositories.get(key);
  let meta: RepositoryMeta;

  if (existing) {
    meta = {
      ...existing,
      description: string(body.description) ?? existing.description,
      private: boolean(body.private, existing.private),
      updatedAt: now,
      version: existing.version + 1,
    };
    deps.store.repositories.put(meta, existing.version);
  } else {
    meta = newRepositoryMeta({
      key,
      defaultBranch,
      actor,
      now,
      description: string(body.description) ?? "",
      private: boolean(body.private, true),
    });
    deps.store.repositories.put(meta, 0);
  }

  // The first protection rule every repository gets: the trunk can be moved
  // only through a pull request, never by a force-push or a delete.
  bootstrapDefaultProtection(deps, key, meta.defaultBranch);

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
  auditRequest(c, deps, {
    action: existing ? "repo.update" : "repo.create",
    claims,
    scope: key,
    target: key,
    detail: { private: meta.private, default_branch: meta.defaultBranch },
  });
  return sendJson(c, forkJson(deps, meta, repo, claims), 201);
}

/**
 * The trunk rule every new repository gets: the default branch moves only through a pull
 * request, never by a force-push or a delete.
 *
 * Shared with the fork route, because a fork is an ordinary repository from the moment it
 * exists, and a fork whose trunk was pushable would be a policy hole that only appears when
 * somebody forks.
 */
function bootstrapDefaultProtection(deps: ApiDeps, key: string, defaultBranch: string): void {
  const protections = deps.store.repo(key).protections;
  const pattern = `refs/heads/${defaultBranch}`;
  if (protections.has(pattern)) return;
  protections.put(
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

/**
 * A parent repository, as GitHub nests it: enough to identify and link it, not a second
 * copy of a repository object that would have to be kept in step with the real one.
 */
function parentJson(deps: ApiDeps, key: string): Record<string, unknown> {
  const meta = deps.store.repositories.get(key);
  return {
    id: numericId(`repo:${key}`),
    node_id: nodeId("Repository", key),
    name: nameOf(key),
    full_name: key,
    private: meta?.private ?? false,
    owner: userJson(deps, ownerOf(key)),
    description: meta?.description ?? "",
    html_url: htmlUrl(deps, `/${key}`),
    url: apiUrl(deps, `/repos/${key}`),
    fork: false,
    default_branch: meta?.defaultBranch ?? "",
    created_at: meta ? iso(meta.createdAt) : null,
    updated_at: meta ? iso(meta.updatedAt) : null,
    forks_url: apiUrl(deps, `/repos/${key}/forks`),
  };
}

/**
 * The fork fields of a repository object.
 *
 * `repositoryJson` answers `fork: false`, a null `parent` and a zero `forks_count` because
 * it describes what Enroute knows, and Enroute has no fork model (D6). The edge lives in the
 * projection, so it is patched in here, for the repository routes that can see it. It belongs
 * in `repositoryJson` beside the other derived counters; that file is outside this change.
 */
function forkFields(deps: ApiDeps, meta: RepositoryMeta): Record<string, unknown> {
  const forks = deps.store.repositories.list().filter((record) => record.forkOf === meta.key);
  const parent = meta.forkOf ? parentJson(deps, meta.forkOf) : null;
  return {
    fork: meta.forkOf !== undefined,
    // Forking exists now, so the advertised capability is true. Nothing is copied when it
    // happens (Enroute has no repository-copy call), which is why the fork starts empty.
    allow_forking: true,
    forks_count: forks.length,
    forks: forks.length,
    network_count: forks.length,
    parent,
    source: parent,
  };
}

/** One repository object, with what the projection knows about forks folded in. */
function forkJson(
  deps: ApiDeps,
  meta: RepositoryMeta,
  repo: Parameters<typeof repositoryJson>[2],
  claims: Parameters<typeof repositoryJson>[3],
): Record<string, unknown> {
  return { ...repositoryJson(deps, meta, repo, claims), ...forkFields(deps, meta) };
}

/** `null` means the request is not a set of topics; an empty array is legitimate. */
function normaliseTopics(input: unknown[]): string[] | null {  const topics = new Set<string>();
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
  api.get("/repositories", (c) =>
    listRepositoriesFor(c, deps, undefined, { publicOnly: true }),
  );

  api.get("/user/repos", (c) => listRepositoriesFor(c, deps));
  api.get("/users/:login/repos", (c) =>
    listRepositoriesFor(c, deps, c.req.param("login")),
  );

  api.post("/user/repos", (c) => createRepository(c, deps, c.get("claims").login));
  api.post("/orgs/:org/repos", (c) =>
    createRepository(c, deps, c.req.param("org")),
  );

  /**
   * Forking (docs/0005, item 1).
   *
   * The fork is an ordinary repository in the caller's namespace — or in the organisation
   * they name, as GitHub does with `organization` — plus one recorded edge saying what it was
   * forked from. That edge is the whole model: Enroute has no repository-copy call, so the
   * fork starts empty and its first push carries whatever history the client sends. Nothing
   * here copies objects, refs or settings from the parent, and nothing here reads untrusted
   * input from it.
   *
   * `default_branch_only`, which GitHub accepts, has nothing to act on for the same reason:
   * there are no branches to copy yet.
   */
  api.post("/repos/:owner/:repo/forks", async (c) => {
    const claims = c.get("claims");
    const body = (await readJson(c)) ?? {};

    // Read on the parent, never write: forking a repository is not a change to it.
    const parent = await loadRepo(c, deps, "read");
    if (parent instanceof Response) return parent;

    const actor = actorFromClaims(claims, deps.publicUrl);
    const organisation = string(body.organization)?.trim();
    const owner = organisation && organisation.length > 0 ? organisation : claims.login;
    const requested = string(body.name)?.trim();
    // A fork keeps the parent's name unless the caller names it, because that is the name a
    // client expects to find under their own namespace after `gh repo fork`.
    const name = requested && requested.length > 0 ? requested : parent.name;

    if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") {
      return unprocessable(c, "Repository name is invalid.");
    }

    const key = `${owner}/${name}`;
    if (key === parent.key) {
      return unprocessable(c, "A repository cannot be forked into itself.");
    }
    if (!canFork(accessOf(c), parent.key, parent.meta, key)) {
      // The parent was readable, so the missing right is the one to name: a 404 here would
      // say the repository is gone, and it is not.
      return forbidden(c, `You do not have write access to ${owner}.`);
    }
    if (deps.registry.has(key)) {
      return unprocessable(c, `The name ${key} is already taken.`);
    }

    let created;
    try {
      created = await deps.enroute.createRepository({
        key,
        defaultBranch: `refs/heads/${parent.meta.defaultBranch}`,
      });
    } catch (error) {
      if (error instanceof EnrouteError) {
        // ALREADY_EXISTS is a name taken between the registry check and this call; anything
        // else is Enroute refusing the write. Both are the caller's to fix, so neither is a
        // 500 — and code 6 keeps the same 422 the registry check would have answered.
        return error.code === 6
          ? unprocessable(c, `The name ${key} is already taken.`)
          : apiError(c, 422, `Enroute refused the fork: ${error.message}`);
      }
      throw error;
    }

    // Visibility is inherited, as GitHub does: a fork of a public repository is public, and
    // one of a private repository stays private.
    const meta: RepositoryMeta = {
      ...newRepositoryMeta({
        key,
        defaultBranch: parent.meta.defaultBranch,
        actor,
        now: deps.now(),
        description: parent.meta.description,
        private: parent.meta.private,
      }),
      forkOf: parent.key,
    };
    deps.store.repositories.put(meta, 0);
    bootstrapDefaultProtection(deps, key, meta.defaultBranch);

    deps.registry.noteCreated(key);
    deps.webhooks?.emit({ repo: key, event: "repository", action: "created", actor });
    auditRequest(c, deps, {
      action: "repo.create",
      claims,
      scope: key,
      target: key,
      detail: { forked_from: parent.key, private: meta.private },
    });

    return sendJson(c, forkJson(deps, meta, created, claims), 201);
  });

  /**
   * The forks of one repository, read from the projection (the only place the edge exists).
   *
   * A private fork the caller may not read is left out rather than listed, the same rule as
   * every other listing: naming it would disclose that it exists.
   */
  api.get("/repos/:owner/:repo/forks", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const forks: Array<{ meta: RepositoryMeta; json: Record<string, unknown> }> = [];
    for (const meta of deps.store.repositories.list()) {
      if (meta.forkOf !== loaded.key) continue;
      if (!canRead(accessOf(c), meta.key, meta)) continue;

      let repo;
      try {
        repo = await deps.enroute.getRepository(meta.key);
      } catch (error) {
        // A fork deleted between the record and this read; the record will be cleaned up by
        // the delete route that removed the repository.
        if (error instanceof EnrouteError && error.code === 5) continue;
        throw error;
      }
      forks.push({ meta, json: forkJson(deps, meta, repo, loaded.claims) });
    }

    forks.sort((left, right) => left.meta.createdAt - right.meta.createdAt);
    const page = pagination(c);
    setLink(c, forks.length, page);
    return sendJson(c, paginate(forks, page).map((fork) => fork.json));
  });

  api.get("/repos/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(
      c,
      forkJson(deps, loaded.meta, loaded.repo, loaded.claims),
    );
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

    const stored = deps.store.repositories.has(loaded.key);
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
      private: boolean(body.private, loaded.meta.private),
      archived: boolean(body.archived, loaded.meta.archived),
      updatedAt: deps.now(),
      version: loaded.meta.version + 1,
    };

    deps.store.repositories.put(updated, stored ? loaded.meta.version : 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "repository",
      action: "edited",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
    });
    auditRequest(c, deps, {
      action: "repo.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: {
        private: updated.private,
        archived: updated.archived,
        visibility_changed: updated.private !== loaded.meta.private,
        archived_changed: updated.archived !== loaded.meta.archived,
      },
    });
    return sendJson(c, forkJson(deps, updated, loaded.repo, loaded.claims));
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

    const stored = deps.store.repositories.has(loaded.key);
    deps.store.repositories.put(
      {
        ...loaded.meta,
        topics,
        updatedAt: deps.now(),
        version: loaded.meta.version + 1,
      },
      stored ? loaded.meta.version : 0,
    );

    auditRequest(c, deps, {
      action: "repo.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: { topics: topics.length },
    });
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
    const parsed = parseMirrorInput(
      body,
      existing,
      actorFromClaims(loaded.claims, deps.publicUrl),
      deps.now(),
    );
    if ("message" in parsed) return unprocessable(c, parsed.message);

    // Run facts describe one upstream, so pointing at a different one drops them: a
    // "last run" against somewhere else would read as current when it is not.
    const keepRun = existing?.upstream === parsed.mirror.upstream ? existing : undefined;
    const stored = deps.store.repositories.has(loaded.key);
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
    deps.store.repositories.put(meta, stored ? loaded.meta.version : 0);

    auditRequest(c, deps, {
      action: "mirror.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      // Never the credential itself: the audit log is not a place to keep one.
      detail: {
        upstream: meta.mirror!.upstream,
        prefixes: meta.mirror!.prefixes.length,
        interval_seconds: meta.mirror!.intervalSeconds,
        credentials: meta.mirror!.credentials !== undefined,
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
    const stored = deps.store.repositories.has(loaded.key);
    deps.store.repositories.put(
      { ...rest, version: loaded.meta.version + 1 },
      stored ? loaded.meta.version : 0,
    );

    auditRequest(c, deps, {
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

    const outcome = await runMirror(mirrorDeps, loaded.key);

    auditRequest(c, deps, {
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
        { mirror: mirrorJson(loaded.key, mirrorOf(deps.store, loaded.key) ?? mirror) },
      );
    }

    const state = mirrorOf(deps.store, loaded.key) ?? mirror;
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
    if (deps.store.repositories.has(loaded.key)) {
      deps.store.repositories.delete(loaded.key, loaded.meta.version);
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
    deps.registry.noteDeleted(loaded.key);
    auditRequest(c, deps, {
      action: "repo.delete",
      claims: loaded.claims,
      scope: loaded.key,
      target: loaded.key,
      detail: { private: loaded.meta.private },
    });

    return c.body(null, 204);
  });
}
