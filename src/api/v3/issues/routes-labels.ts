import type { Hono } from "hono";

import type { LabelRecord, RepoStore } from "../../../store/types";
import {
  loadRepo,
  paginate,
  pagination,
  sendJson,
  setLink,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { labelColour, labelJson } from "./labels";
import { labelsOf, numberParam, onIssueOrPull, readJson } from "./shared";
import { normaliseLabels, stringList } from "./string-list";

export function registerLabelRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── labels ──────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const labels = await deps.store.repo(loaded.key).labels.list();
    const page = pagination(c);
    setLink(c, labels.length, page);
    return sendJson(
      c,
      paginate(labels, page).map((label) => labelJson(deps, loaded.key, label)),
    );
  });

  api.post("/repos/:owner/:repo/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!body || !name) return unprocessable(c, "name is required.");

    const repo = deps.store.repo(loaded.key);
    if (
      (await repo.labels.list()).some((label) => label.name.toLowerCase() === name.toLowerCase())
    ) {
      return unprocessable(c, "That label already exists.");
    }

    const label: LabelRecord = {
      id: name,
      version: 1,
      name,
      color: labelColour(body.color),
      description: typeof body.description === "string" ? body.description : "",
    };
    await repo.labels.put(label, 0);
    return sendJson(c, labelJson(deps, loaded.key, label), 201);
  });

  const labelName = (c: ApiContext): string => {
    const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}/labels/`;
    const index = c.req.path.indexOf(marker);
    return index === -1 ? "" : decodeURIComponent(c.req.path.slice(index + marker.length));
  };

  api.get("/repos/:owner/:repo/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const name = labelName(c);
    const label = (await deps.store.repo(loaded.key).labels.list()).find(
      (candidate) => candidate.name === name,
    );
    if (!label) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, labelJson(deps, loaded.key, label));
  });

  api.patch("/repos/:owner/:repo/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const name = labelName(c);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const label = (await repo.labels.list()).find((candidate) => candidate.name === name);
    if (!label) return c.json({ message: "Not Found" }, 404);

    const updated: LabelRecord = {
      ...label,
      name:
        typeof body.new_name === "string" && body.new_name.trim()
          ? body.new_name.trim()
          : label.name,
      color: body.color !== undefined ? labelColour(body.color) : label.color,
      description: typeof body.description === "string" ? body.description : label.description,
      version: label.version + 1,
    };
    if (updated.id !== updated.name) {
      await repo.labels.delete(label.id, label.version);
      await repo.labels.put({ ...updated, id: updated.name }, 0);
    } else {
      await repo.labels.put(updated, label.version);
    }
    return sendJson(c, labelJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const name = labelName(c);
    const repo = deps.store.repo(loaded.key);
    const label = (await repo.labels.list()).find((candidate) => candidate.name === name);
    if (!label) return c.json({ message: "Not Found" }, 404);
    await repo.labels.delete(label.id, label.version);
    return c.body(null, 204);
  });

  const storedLabel = async (repo: RepoStore, name: string): Promise<LabelRecord> =>
    (await repo.labels.get(name)) ?? {
      id: name,
      name,
      color: "ededed",
      description: "",
      version: 1,
    };

  api.post("/repos/:owner/:repo/issues/:number/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const names = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({
        ...issue,
        labels: [...new Set([...issue.labels, ...names])],
        updatedAt: deps.now(),
      }),
      pull: (pull) => ({
        ...pull,
        labels: [...new Set([...(pull.labels ?? []), ...names])],
        updatedAt: deps.now(),
      }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      await Promise.all(
        labelsOf(updated).map(async (name) =>
          labelJson(deps, loaded.key, await storedLabel(repo, name)),
        ),
      ),
    );
  });

  api.put("/repos/:owner/:repo/issues/:number/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const labels = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({ ...issue, labels, updatedAt: deps.now() }),
      pull: (pull) => ({ ...pull, labels, updatedAt: deps.now() }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      await Promise.all(
        labels.map(async (name) => labelJson(deps, loaded.key, await storedLabel(repo, name))),
      ),
    );
  });

  api.delete("/repos/:owner/:repo/issues/:number/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}/issues/${number}/labels/`;
    const index = c.req.path.indexOf(marker);
    const name = index === -1 ? "" : decodeURIComponent(c.req.path.slice(index + marker.length));

    const repo = deps.store.repo(loaded.key);
    const without = (labels: string[]) => labels.filter((label) => label !== name);
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({ ...issue, labels: without(issue.labels), updatedAt: deps.now() }),
      pull: (pull) => ({ ...pull, labels: without(pull.labels ?? []), updatedAt: deps.now() }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return c.body(null, 204);
  });
}
