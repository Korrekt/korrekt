import type { Hono } from "hono";

import { visibilityOf, type RepositoryMeta } from "../../../store/types";
import {
  actorFromClaims,
  auditRequest,
  loadRepo,
  putWithAudit,
  repositoryJson,
  sendJson,
  unprocessable,
  visibilityFromBody,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { boolean, normaliseTopics, readJson, string, withVisibility } from "./shared";

export function registerRepositorySettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
}
