import type { Hono } from "hono";

import {
  deleteWithAudit,
  loadRepo,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/**
 * Issue dependencies: "blocked by" and "blocking" (0082).
 *
 * GitHub's routes, because that is what a client addresses. A dependency is one row with
 * both ends on it, so the two directions are one fact and neither list needs a scan of the
 * other's records. Same repository only: a cross-repository dependency would need write
 * there, which the issue routes do not have.
 */
function dependencyId(blocked: number, blocking: number): string {
  return `blocked:${blocked}:${blocking}`;
}

export function registerDependencyRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
    return c.req
      .json<Record<string, unknown>>()
      .then((value) => (typeof value === "object" && value !== null ? value : undefined))
      .catch(() => undefined);
  }

  /** The issue the route names, or the refusal. */
  async function subject(c: ApiContext, access: "read" | "write") {
    const loaded = await loadRepo(c, deps, access);
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    if (!(await repo.issues.get(String(number)))) return c.json({ message: "Not Found" }, 404);
    return { ok: true as const, key: loaded.key, number, repo };
  }

  /** An issue's own JSON, as the dependency lists answer it. */
  const issueJsonFor = async (key: string, number: number) => {
    const repo = deps.store.repo(key);
    const issue = await repo.issues.get(String(number));
    if (!issue) return undefined;
    return {
      id: numericId(`issue:${key}:${number}`),
      number,
      title: issue.title,
      state: issue.state,
      html_url: `${deps.publicUrl}/${key}/issues/${number}`,
    };
  };

  api.get("/repos/:owner/:repo/issues/:number/dependencies/blocked_by", async (c) => {
    const found = await subject(c, "read");
    if (found instanceof Response) return found;
    const rows = (await found.repo.dependencies.list()).filter(
      (row) => row.blockedNumber === found.number,
    );
    const items = await Promise.all(rows.map((row) => issueJsonFor(found.key, row.blockingNumber)));
    return sendJson(
      c,
      items.filter((item) => item !== undefined),
    );
  });

  api.get("/repos/:owner/:repo/issues/:number/dependencies/blocking", async (c) => {
    const found = await subject(c, "read");
    if (found instanceof Response) return found;
    const rows = (await found.repo.dependencies.list()).filter(
      (row) => row.blockingNumber === found.number,
    );
    const items = await Promise.all(rows.map((row) => issueJsonFor(found.key, row.blockedNumber)));
    return sendJson(
      c,
      items.filter((item) => item !== undefined),
    );
  });

  api.post("/repos/:owner/:repo/issues/:number/dependencies/blocked_by", async (c) => {
    const found = await subject(c, "write");
    if (found instanceof Response) return found;
    const body = (await readJson(c)) ?? {};

    // GitHub names the blocker by `issue_id` (its numeric id); a number is accepted too
    // because that is what a person has in front of them.
    let blocking: number | undefined;
    if (typeof body.issue_id === "number" && Number.isInteger(body.issue_id)) {
      const issue = (await found.repo.issues.list()).find(
        (candidate) => numericId(`issue:${found.key}:${candidate.number}`) === body.issue_id,
      );
      blocking = issue?.number;
    } else if (typeof body.number === "number" && Number.isInteger(body.number)) {
      blocking = body.number;
    }
    if (blocking === undefined) {
      return unprocessable(c, "issue_id (or number) must name an issue in this repository.");
    }
    if (blocking === found.number) {
      return unprocessable(c, "An issue cannot be blocked by itself.");
    }
    if (!(await found.repo.issues.get(String(blocking)))) {
      return unprocessable(c, `Issue #${blocking} does not exist in this repository.`);
    }

    const id = dependencyId(found.number, blocking);
    const existing = await found.repo.dependencies.get(id);
    if (!existing) {
      await putWithAudit(
        c,
        deps,
        found.repo.dependencies,
        {
          id,
          version: 1,
          blockedNumber: found.number,
          blockingNumber: blocking,
          createdBy: c.get("claims").login,
          createdAt: deps.now(),
        },
        0,
        {
          action: "issue.dependency",
          scope: found.key,
          target: `${found.key}#${found.number}`,
          detail: { blocked_by: blocking, added: true },
        },
      );
    }
    const item = await issueJsonFor(found.key, blocking);
    return sendJson(c, item, 201);
  });

  api.delete("/repos/:owner/:repo/issues/:number/dependencies/blocked_by/:blocking", async (c) => {
    const found = await subject(c, "write");
    if (found instanceof Response) return found;
    const blocking = Number(c.req.param("blocking"));
    if (!Number.isInteger(blocking)) return c.json({ message: "Not Found" }, 404);
    const id = dependencyId(found.number, blocking);
    const existing = await found.repo.dependencies.get(id);
    if (!existing) return c.json({ message: "Not Found" }, 404);
    await deleteWithAudit(c, deps, found.repo.dependencies, id, existing.version, {
      action: "issue.dependency",
      scope: found.key,
      target: `${found.key}#${found.number}`,
      detail: { blocked_by: blocking, added: false },
    });
    return c.body(null, 204);
  });

  /** The two lists in one answer, for the pane that draws both facts. */
  api.get("/repos/:owner/:repo/issues/:number/dependencies", async (c) => {
    const found = await subject(c, "read");
    if (found instanceof Response) return found;
    const rows = await found.repo.dependencies.list();
    const blockedBy = await Promise.all(
      rows
        .filter((row) => row.blockedNumber === found.number)
        .map((row) => issueJsonFor(found.key, row.blockingNumber)),
    );
    const blocking = await Promise.all(
      rows
        .filter((row) => row.blockingNumber === found.number)
        .map((row) => issueJsonFor(found.key, row.blockedNumber)),
    );
    return sendJson(c, {
      blocked_by: blockedBy.filter((item) => item !== undefined),
      blocking: blocking.filter((item) => item !== undefined),
    });
  });
}
