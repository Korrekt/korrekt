import type { Hono } from "hono";

import { relationId, type RelationRecord } from "../../store/types";
import {
  accessOf,
  deleteRelationWithAudit,
  loadRepo,
  numericId,
  putRelationWithAudit,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import {
  parseReference,
  refOf,
  relationEnds,
  repositoryKey,
  sameEnd,
  type IssueEnd,
  type RelationEnds,
} from "./issues/relation-ends";

/**
 * Issue dependencies: "blocked by" and "blocking" (0082, 0110).
 *
 * GitHub's routes, because that is what a client addresses. A dependency is one row with
 * both ends on it, so the two directions are one fact and neither list needs a scan of the
 * other's records. Either end may be in another repository: the blocker is named as it is
 * here (`number`) or in full (`owner/name#12`, or `repo` beside `number`), and a far end
 * the caller may not read is not drawn at all.
 */
const KIND = "blocks" as const;

/** The rows where `end` is the blocker. */
function fromRows(rows: RelationRecord[], end: IssueEnd): RelationRecord[] {
  return rows.filter((row) => row.fromScope === end.scope && row.fromNumber === end.number);
}

/** The rows where `end` is the issue being blocked. */
function toRows(rows: RelationRecord[], end: IssueEnd): RelationRecord[] {
  return rows.filter((row) => row.toScope === end.scope && row.toNumber === end.number);
}

/** The two lists, each end drawn only where this caller may read it (0110). */
async function drawBoth(view: RelationEnds, end: IssueEnd) {
  const rows = (await view.touching(end)).filter((row) => row.kind === KIND);
  const [blockedBy, blocking] = await Promise.all([
    Promise.all(
      toRows(rows, end).map((row) => view.draw({ scope: row.fromScope, number: row.fromNumber })),
    ),
    Promise.all(
      fromRows(rows, end).map((row) => view.draw({ scope: row.toScope, number: row.toNumber })),
    ),
  ]);
  return {
    blocked_by: blockedBy.filter((item) => item !== undefined),
    blocking: blocking.filter((item) => item !== undefined),
  };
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
    if (!(await deps.store.repo(loaded.key).issues.get(String(number)))) {
      return c.json({ message: "Not Found" }, 404);
    }
    return { ok: true as const, key: loaded.key, number };
  }

  /**
   * The blocker a POST body names.
   *
   * `issue_id` is GitHub's numeric id and can only be reversed inside this repository
   * without a scan (0110). `number` is accepted as a plain number, and cross-repository
   * either as `owner/name#12` or as a number beside `"repo": "owner/name"` — the two
   * spellings a client actually has, at no cost to the route.
   */
  async function blockerFrom(
    c: ApiContext,
    body: Record<string, unknown>,
    near: string,
  ): Promise<IssueEnd | Response> {
    if (body.issue_id !== undefined) {
      if (typeof body.issue_id !== "number" || !Number.isInteger(body.issue_id)) {
        return unprocessable(c, "issue_id must be an issue id in this repository.");
      }
      const issue = (await deps.store.repo(near).issues.list()).find(
        (candidate) => numericId(`issue:${near}:${candidate.number}`) === body.issue_id,
      );
      if (!issue) {
        return unprocessable(c, `issue_id ${body.issue_id} names no issue in this repository.`);
      }
      return { scope: near, number: issue.number };
    }
    const parsed = parseReference(body.number);
    if (!parsed) {
      return unprocessable(
        c,
        'number must be an issue number ("12") or a reference ("owner/name#12").',
      );
    }
    let scope = parsed.scope ?? near;
    if (body.repo !== undefined) {
      const named = repositoryKey(body.repo);
      if (!named) return unprocessable(c, 'repo must name a repository as "owner/name".');
      if (parsed.scope !== undefined && parsed.scope !== named) {
        return unprocessable(c, "repo and number name different repositories.");
      }
      scope = named;
    }
    return { scope, number: parsed.number };
  }

  api.get("/repos/:owner/:repo/issues/:number/dependencies/blocked_by", async (c) => {
    const found = await subject(c, "read");
    if (found instanceof Response) return found;
    const view = relationEnds(deps, await accessOf(c));
    return sendJson(
      c,
      (await drawBoth(view, { scope: found.key, number: found.number })).blocked_by,
    );
  });

  api.get("/repos/:owner/:repo/issues/:number/dependencies/blocking", async (c) => {
    const found = await subject(c, "read");
    if (found instanceof Response) return found;
    const view = relationEnds(deps, await accessOf(c));
    return sendJson(c, (await drawBoth(view, { scope: found.key, number: found.number })).blocking);
  });

  api.post("/repos/:owner/:repo/issues/:number/dependencies/blocked_by", async (c) => {
    const found = await subject(c, "write");
    if (found instanceof Response) return found;
    const body = (await readJson(c)) ?? {};
    const view = relationEnds(deps, await accessOf(c));
    const blocked: IssueEnd = { scope: found.key, number: found.number };

    const blocker = await blockerFrom(c, body, found.key);
    if (blocker instanceof Response) return blocker;
    if (sameEnd(blocker, blocked)) {
      return unprocessable(c, "An issue cannot be blocked by itself.");
    }
    // Read on the far end is what a relation needs (0110). A repository the caller may not
    // read answers exactly what one that does not exist answers, or the refusal would map
    // the forge; a missing issue inside a repository they *can* read is named by number.
    if (!(await view.readable(blocker.scope))) return c.json({ message: "Not Found" }, 404);
    if (!(await view.issue(blocker.scope, blocker.number))) {
      return unprocessable(
        c,
        blocker.scope === found.key
          ? `Issue #${blocker.number} does not exist in this repository.`
          : `Issue ${refOf(blocker)} does not exist.`,
      );
    }

    const id = relationId(KIND, blocker, blocked);
    if (!(await deps.store.relations.get(id))) {
      await putRelationWithAudit(
        c,
        deps,
        {
          id,
          version: 1,
          kind: KIND,
          fromScope: blocker.scope,
          fromNumber: blocker.number,
          toScope: blocked.scope,
          toNumber: blocked.number,
          createdBy: c.get("claims").login,
          createdAt: deps.now(),
        },
        {
          action: "issue.dependency",
          scope: found.key,
          target: refOf(blocked),
          detail: { blocked_by: refOf(blocker), blocked: refOf(blocked), added: true },
        },
      );
    }
    return sendJson(c, await view.draw(blocker), 201);
  });

  api.delete("/repos/:owner/:repo/issues/:number/dependencies/blocked_by/:blocking", async (c) => {
    const found = await subject(c, "write");
    if (found instanceof Response) return found;
    const blocking = Number(c.req.param("blocking"));
    if (!Number.isInteger(blocking) || blocking <= 0) return c.json({ message: "Not Found" }, 404);
    const named = c.req.query("repo");
    let scope = found.key;
    if (named !== undefined) {
      const key = repositoryKey(named);
      if (!key) return unprocessable(c, 'repo must name a repository as "owner/name".');
      scope = key;
    }
    const near: IssueEnd = { scope: found.key, number: found.number };
    const far: IssueEnd = { scope, number: blocking };
    // Either end may withdraw the row, with write on its own side (0110). The blocked issue
    // names its blocker; the blocker names the issue it blocks in the same URL, so a client
    // at either pane can withdraw it. The route's own orientation wins where both exist.
    const row =
      (await deps.store.relations.get(relationId(KIND, far, near))) ??
      (await deps.store.relations.get(relationId(KIND, near, far)));
    if (!row) return c.json({ message: "Not Found" }, 404);
    await deleteRelationWithAudit(c, deps, row.id, {
      action: "issue.dependency",
      scope: found.key,
      target: refOf(near),
      detail: {
        blocked_by: refOf({ scope: row.fromScope, number: row.fromNumber }),
        blocked: refOf({ scope: row.toScope, number: row.toNumber }),
        added: false,
      },
    });
    return c.body(null, 204);
  });

  /** The two lists in one answer, for the pane that draws both facts. */
  api.get("/repos/:owner/:repo/issues/:number/dependencies", async (c) => {
    const found = await subject(c, "read");
    if (found instanceof Response) return found;
    const view = relationEnds(deps, await accessOf(c));
    return sendJson(c, await drawBoth(view, { scope: found.key, number: found.number }));
  });
}
