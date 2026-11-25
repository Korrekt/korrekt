/**
 * Blocking a person (0087).
 *
 * GitHub's routes, because that is what `gh api` and editors address. A block is not
 * moderation: nothing is deleted and nobody else sees it. What it does is refuse a follow
 * in either direction and take the blocked person's activity out of the blocker's
 * timeline — and, symmetrically, the blocker's out of the blocked person's, because a
 * one-way block that still shows the blocker's work is a block the blocked person can keep
 * reading.
 */

import type { Hono } from "hono";

import type { BlockRecord, Store } from "../../store/types";
import {
  apiError,
  deleteWithAudit,
  paginate,
  pagination,
  putWithAudit,
  sendJson,
  setLink,
  userJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/** Who a person blocked, and who blocked them. Both matter before any interaction. */
export interface BlockView {
  blocked: Set<string>;
  blockedBy: Set<string>;
}

export async function blockView(store: Store, login: string | undefined): Promise<BlockView> {
  const view: BlockView = { blocked: new Set(), blockedBy: new Set() };
  if (!login) return view;
  for (const edge of await store.blocks.list()) {
    if (edge.blocker === login) view.blocked.add(edge.blocked);
    if (edge.blocked === login) view.blockedBy.add(edge.blocker);
  }
  return view;
}

/** Whether two people are hidden from each other, by either side's choice. */
export function blockedBetween(view: BlockView, other: string): boolean {
  return view.blocked.has(other) || view.blockedBy.has(other);
}

/** The logins whose activity a viewer should not see: the people they blocked. */
export async function hiddenFor(store: Store, login: string | undefined): Promise<string[]> {
  return [...(await blockView(store, login)).blocked];
}

export function registerBlockRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/user/blocks", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const blocked = (await deps.store.blocks.list())
      .filter((edge) => edge.blocker === claims.login)
      .map((edge) => edge.blocked)
      .sort();
    const page = pagination(c);
    setLink(c, blocked.length, page);
    return sendJson(
      c,
      await Promise.all(paginate(blocked, page).map((login) => userJson(deps, login, claims))),
    );
  });

  api.get("/user/blocks/:login", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const target = (c.req.param("login") ?? "").toLowerCase();
    const edge = await deps.store.blocks.get(`${claims.login}:${target}`);
    return edge ? c.body(null, 204) : c.json({ message: "Not Found" }, 404);
  });

  api.put("/user/blocks/:login", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const target = (c.req.param("login") ?? "").toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(target)) {
      return apiError(c, 422, "That is not a user handle.");
    }
    if (target === claims.login) return apiError(c, 422, "You cannot block yourself.");
    if (!(await deps.store.users.get(target))) return apiError(c, 404, "Not Found");

    const id = `${claims.login}:${target}`;
    if (!(await deps.store.blocks.has(id))) {
      const record: BlockRecord = {
        id,
        version: 1,
        blocker: claims.login,
        blocked: target,
        createdAt: deps.now(),
      };
      await putWithAudit(c, deps, deps.store.blocks, record, 0, {
        action: "user.block",
        scope: "",
        target: `@${claims.login}->@${target}`,
        detail: { blocked: true },
      });
      // A follow in either direction goes with the block, in the same request: the lists
      // are read by other people, and a block that leaves them standing is not a block.
      for (const edgeId of [`${claims.login}->${target}`, `${target}->${claims.login}`]) {
        const edge = await deps.store.follows.get(edgeId);
        if (edge) await deps.store.follows.delete(edge.id, edge.version);
      }
    }
    return c.body(null, 204);
  });

  api.delete("/user/blocks/:login", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const target = (c.req.param("login") ?? "").toLowerCase();
    const edge = await deps.store.blocks.get(`${claims.login}:${target}`);
    if (!edge) return c.body(null, 204);
    await deleteWithAudit(c, deps, deps.store.blocks, edge.id, edge.version, {
      action: "user.block",
      scope: "",
      target: `@${claims.login}->@${target}`,
      detail: { blocked: false },
    });
    return c.body(null, 204);
  });

  /** Whether the signed-in person has blocked anyone, for the page's own question. */
  api.get("/user/blocked_summary", async (c: ApiContext) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const view = await blockView(deps.store, claims.login);
    return sendJson(c, {
      blocked: [...view.blocked].sort(),
      blocked_by: [...view.blockedBy].sort(),
    });
  });
}
