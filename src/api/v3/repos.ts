import type { Hono } from "hono";

import { EnrouteError } from "../../enroute/grpc/status";
import {
  accessOf,
  actorFromClaims,
  apiError,
  auditRequest,
  canRead,
  canWrite,
  forbidden,
  loadRepo,
  metaFor,
  newRepositoryMeta,
  ownerOf,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import type { RepositoryMeta } from "../../store/types";
import { removeRepositoryDirectory } from "../../store/store";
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
      json: repositoryJson(deps, meta, repo, claims),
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
  const protections = deps.store.repo(key).protections;
  const pattern = `refs/heads/${meta.defaultBranch}`;
  if (!protections.has(pattern)) {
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
  return sendJson(c, repositoryJson(deps, meta, repo, claims), 201);
}

/** `null` means the request is not a set of topics; an empty array is legitimate. */
function normaliseTopics(input: unknown[]): string[] | null {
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

  api.get("/repos/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(
      c,
      repositoryJson(deps, loaded.meta, loaded.repo, loaded.claims),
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
    return sendJson(c, repositoryJson(deps, updated, loaded.repo, loaded.claims));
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
