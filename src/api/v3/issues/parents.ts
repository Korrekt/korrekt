/**
 * The subtask relation: one issue's direct parent, and a parent's direct children (0093,
 * 0110).
 *
 * The relation is a row naming both ends, so both directions are one indexed read of the
 * relation table and never a scan of the issues. Either end may live in another
 * repository, and both ends are checked on the rule: a parent that already has a parent is
 * refused across repositories exactly as within one, because a deeper tree is a later
 * decision and allowing it here would decide it by accident.
 */

import { relationId, type RelationRecord, type Store } from "../../../store/types";
import {
  accessOf,
  deleteRelationWithAudit,
  putRelationWithAudit,
  type Access,
  type ApiContext,
  type ApiDeps,
} from "../helpers";

import { findPullByNumber } from "./shared";
import {
  parseReference,
  refOf,
  relationEnds,
  sameEnd,
  type IssueEnd,
  type RelationEnds,
} from "./relation-ends";

const KIND = "subtask" as const;

/** Every subtask row naming this issue on either end — one indexed read (0110). */
async function rowsOf(store: Store, end: IssueEnd): Promise<RelationRecord[]> {
  return (await store.relations.touching(end.scope, end.number)).filter((row) => row.kind === KIND);
}

/** The parent of one issue, or undefined: a child has at most one (0093). */
export async function parentOf(store: Store, child: IssueEnd): Promise<IssueEnd | undefined> {
  const row = (await rowsOf(store, child)).find(
    (candidate) => candidate.toScope === child.scope && candidate.toNumber === child.number,
  );
  return row ? { scope: row.fromScope, number: row.fromNumber } : undefined;
}

/** One issue's direct children, in number order, from the relation rows alone. */
export async function childrenOf(store: Store, parent: IssueEnd): Promise<IssueEnd[]> {
  return (await rowsOf(store, parent))
    .filter((row) => row.fromScope === parent.scope && row.fromNumber === parent.number)
    .map((row) => ({ scope: row.toScope, number: row.toNumber }))
    .sort((left, right) =>
      left.scope === right.scope ? left.number - right.number : left.scope < right.scope ? -1 : 1,
    );
}

/** What a page remembers between rows of the same request (0110). */
export interface ParentCache {
  /** Each row's parent, from one relation lookup per row of the page. */
  parents?: Map<number, Promise<IssueEnd | null>>;
  /** One request's view of relation ends: each repository read once. */
  relations?: RelationEnds;
}

/**
 * The parent a row would draw, or null when it must not be drawn.
 *
 * 0110's table answers "who is the parent of this" as one indexed lookup, so a page costs
 * one lookup per row rather than a scan of a table shared with every other repository —
 * concurrent, because the list route builds its page with `Promise.all`. The parent's
 * repository is read only when the row exists, and the row is dropped when the viewer may
 * not read it: a number is a fact about a repository the reader cannot see.
 */
export async function parentDrawn(
  deps: ApiDeps,
  child: IssueEnd,
  access: Access,
  cache?: ParentCache,
): Promise<IssueEnd | null> {
  // One view for the page, created before the first `await` so concurrent rows share it.
  const view = cache
    ? (cache.relations ??= relationEnds(deps, access))
    : relationEnds(deps, access);
  const load = async (): Promise<IssueEnd | null> => {
    const parent = await parentOf(deps.store, child);
    return parent && (await view.draw(parent)) ? parent : null;
  };
  if (!cache) return await load();
  cache.parents ??= new Map();
  const asked = cache.parents.get(child.number) ?? load();
  cache.parents.set(child.number, asked);
  return await asked;
}

export type ParentChoice = { parent: IssueEnd | null | undefined };
export type ParentRefusal = { message: string };

/**
 * What a `parent` value means, or the sentence refusing it. `null` and `""` remove the
 * relation; `undefined` leaves it alone, which is what a patch that never mentions a
 * parent must do. A parent is `12` for this repository or `"owner/name#12"` for another.
 */
export async function resolveParent(
  c: ApiContext,
  deps: ApiDeps,
  child: IssueEnd,
  value: unknown,
): Promise<ParentChoice | ParentRefusal> {
  if (value === undefined) return { parent: undefined };
  if (value === null || value === "") return { parent: null };
  const parsed = parseReference(value);
  if (!parsed) {
    return { message: 'parent must be an issue number, "owner/name#12", or null.' };
  }
  const parent: IssueEnd = { scope: parsed.scope ?? child.scope, number: parsed.number };
  if (sameEnd(parent, child)) return { message: "An issue cannot be its own parent." };

  // Read on both ends is what a relation needs; write is on the child's own side (0110).
  // A repository the caller cannot read is refused without saying whether it exists.
  const view = relationEnds(deps, await accessOf(c));
  if (!(await view.readable(parent.scope))) {
    return { message: `${refOf(parent)} names a repository you cannot read.` };
  }
  if (!(await view.issue(parent.scope, parent.number))) {
    // Numbers are shared by issues and pulls, so naming a pull says so rather than
    // claiming nothing is there (0093).
    if (await findPullByNumber(deps.store.repo(parent.scope), parent.number)) {
      return {
        message:
          parent.scope === child.scope
            ? `#${parent.number} is a pull request, not an issue.`
            : `${refOf(parent)} is a pull request, not an issue.`,
      };
    }
    return {
      message:
        parent.scope === child.scope
          ? `Issue #${parent.number} does not exist in this repository.`
          : `Issue ${refOf(parent)} does not exist.`,
    };
  }
  // A row naming an issue that no longer exists is not a relation (0110), so it neither
  // blocks a new parent nor counts as a subtask of its own.
  const grandparent = await parentOf(deps.store, parent);
  if (grandparent && (await view.issue(grandparent.scope, grandparent.number))) {
    return {
      message: `${refOf(parent)} is already a subtask of ${refOf(grandparent)}; a subtask cannot have subtasks.`,
    };
  }
  // The other end of the same rule: a parent that became a child would put its own
  // children one level deeper, which is the nesting this decision leaves undecided.
  const children = await childrenOf(deps.store, child);
  const live = await Promise.all(
    children.map(async (entry) =>
      (await view.issue(entry.scope, entry.number)) ? entry : undefined,
    ),
  );
  if (live.some((entry) => entry !== undefined)) {
    return {
      message: `#${child.number} has subtasks of its own; an issue that is a parent cannot become one.`,
    };
  }
  return { parent };
}

function auditDetail(child: IssueEnd, parent: IssueEnd, added: boolean) {
  return { parent: refOf(parent), child: refOf(child), added };
}

/**
 * Record the relation, audited in the same write as the row (0093, rule 13).
 *
 * Changing a parent is two writes — the old row removed, the new one added — each audited.
 * A child whose new parent could not be written is left with none, which is visible and
 * retryable; the alternative is a moment with two parents, which the relation's shape
 * forbids.
 */
export async function writeParent(
  c: ApiContext,
  deps: ApiDeps,
  child: IssueEnd,
  parent: IssueEnd | null | undefined,
  actor: string,
): Promise<void> {
  if (parent === undefined) return;
  const existing = await parentOf(deps.store, child);

  if (parent === null) {
    if (!existing) return;
    await deleteRelationWithAudit(c, deps, relationId(KIND, existing, child), {
      action: "issue.parent",
      scope: child.scope,
      target: refOf(child),
      detail: auditDetail(child, existing, false),
    });
    return;
  }
  if (existing && sameEnd(existing, parent)) return;
  if (existing) {
    await deleteRelationWithAudit(c, deps, relationId(KIND, existing, child), {
      action: "issue.parent",
      scope: child.scope,
      target: refOf(child),
      detail: auditDetail(child, existing, false),
    });
  }
  await putRelationWithAudit(
    c,
    deps,
    {
      id: relationId(KIND, parent, child),
      version: 1,
      kind: KIND,
      fromScope: parent.scope,
      fromNumber: parent.number,
      toScope: child.scope,
      toNumber: child.number,
      createdBy: actor,
      createdAt: deps.now(),
    },
    {
      action: "issue.parent",
      scope: child.scope,
      target: refOf(child),
      detail: auditDetail(child, parent, true),
    },
  );
}

/**
 * Detach one child from a parent, from the parent's side (0110).
 *
 * The child's side removes the relation by patching its own `parent`; this is what the
 * parent's pane draws beside its subtask list, and it needs write only on the repository
 * the parent lives in.
 */
export async function removeSubtask(
  c: ApiContext,
  deps: ApiDeps,
  parent: IssueEnd,
  child: IssueEnd,
): Promise<boolean> {
  const row =
    (await deps.store.relations.get(relationId(KIND, parent, child))) ??
    (await deps.store.relations.get(relationId(KIND, child, parent)));
  if (!row) return false;
  await deleteRelationWithAudit(c, deps, row.id, {
    action: "issue.parent",
    scope: parent.scope,
    target: refOf({ scope: row.toScope, number: row.toNumber }),
    detail: auditDetail(
      { scope: row.toScope, number: row.toNumber },
      { scope: row.fromScope, number: row.fromNumber },
      false,
    ),
  });
  return true;
}

/**
 * Remove every relation row that names this issue (0093), before the issue itself goes.
 *
 * Both directions, because both name the issue — across repositories too, since 0110 moved
 * the row out of either repository. A child is orphaned rather than deleted — a subtask is
 * work in its own right, not a checklist item on its parent — and a parent's removal
 * leaves its children top-level. Each removal is audited like the write that made it.
 */
export async function clearParentRows(
  c: ApiContext,
  deps: ApiDeps,
  deleted: IssueEnd,
): Promise<void> {
  for (const row of await rowsOf(deps.store, deleted)) {
    const child = { scope: row.toScope, number: row.toNumber };
    const parent = { scope: row.fromScope, number: row.fromNumber };
    await deleteRelationWithAudit(c, deps, row.id, {
      action: "issue.parent",
      scope: deleted.scope,
      target: refOf(child),
      detail: { ...auditDetail(child, parent, false), deleted_issue: refOf(deleted) },
    });
  }
}
