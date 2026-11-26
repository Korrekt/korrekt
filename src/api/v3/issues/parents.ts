/**
 * The subtask relation: one issue's direct parent, and a parent's direct children (0093).
 *
 * The relation is a row, so both directions are one read of the relation rows and never a
 * scan of the issues. A parent that already has a parent is refused: a deeper tree is a
 * later decision, and allowing it here would decide it by accident.
 */

import { deleteWithAudit, putWithAudit, type ApiContext, type ApiDeps } from "../helpers";
import { parentId, type RepoStore } from "../../../store/types";

import { findPullByNumber } from "./shared";

/** The parent of one issue, or undefined: the row's id is the child (0093). */
export async function parentOf(repo: RepoStore, child: number): Promise<number | undefined> {
  return (await repo.issueParents.get(parentId(child)))?.parentNumber;
}

/** One issue's direct children, in number order, from the relation rows alone. */
export async function childrenOf(repo: RepoStore, parent: number): Promise<number[]> {
  const rows = await repo.issueParents.list();
  return rows
    .filter((row) => row.parentNumber === parent)
    .map((row) => row.childNumber)
    .sort((a, b) => a - b);
}

export type ParentChoice = { parent: number | null | undefined };
export type ParentRefusal = { message: string };

/**
 * What a `parent` value means, or the sentence refusing it. `null` and `""` remove the
 * relation; `undefined` leaves it alone, which is what a patch that never mentions a
 * parent must do.
 */
export async function resolveParent(
  repo: RepoStore,
  child: number,
  value: unknown,
): Promise<ParentChoice | ParentRefusal> {
  if (value === undefined) return { parent: undefined };
  if (value === null || value === "") return { parent: null };
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    return { message: "parent must be an issue number in this repository, or null." };
  }
  if (number === child) return { message: "An issue cannot be its own parent." };
  if (!(await repo.issues.get(String(number)))) {
    return {
      message: (await findPullByNumber(repo, number))
        ? `#${number} is a pull request, not an issue.`
        : `Issue #${number} does not exist in this repository.`,
    };
  }
  const grandparent = await parentOf(repo, number);
  if (grandparent !== undefined) {
    return {
      message: `#${number} is already a subtask of #${grandparent}; a subtask cannot have subtasks.`,
    };
  }
  // The other end of the same rule: a parent that became a child would put its own
  // children one level deeper, which is the nesting this decision leaves undecided.
  const children = await childrenOf(repo, child);
  if (children.length > 0) {
    return {
      message: `#${child} has subtasks of its own; an issue that is a parent cannot become one.`,
    };
  }
  return { parent: number };
}

/**
 * Record the relation, audited in the same write as the row (0093).
 *
 * Changing a parent is two writes — the old row removed, the new one added — each audited.
 * A child whose new parent could not be written is left with none, which is visible and
 * retryable; the alternative is a moment with two parents, which the id forbids.
 */
export async function writeParent(
  c: ApiContext,
  deps: ApiDeps,
  key: string,
  repo: RepoStore,
  child: number,
  parent: number | null | undefined,
  actor: string,
): Promise<void> {
  if (parent === undefined) return;
  const existing = await repo.issueParents.get(parentId(child));

  if (parent === null) {
    if (!existing) return;
    await deleteWithAudit(c, deps, repo.issueParents, existing.id, existing.version, {
      action: "issue.parent",
      scope: key,
      target: `${key}#${child}`,
      detail: { parent: existing.parentNumber, added: false },
    });
    return;
  }
  if (existing?.parentNumber === parent) return;
  if (existing) {
    await deleteWithAudit(c, deps, repo.issueParents, existing.id, existing.version, {
      action: "issue.parent",
      scope: key,
      target: `${key}#${child}`,
      detail: { parent: existing.parentNumber, added: false },
    });
  }
  await putWithAudit(
    c,
    deps,
    repo.issueParents,
    {
      id: parentId(child),
      version: 1,
      childNumber: child,
      parentNumber: parent,
      createdBy: actor,
      createdAt: deps.now(),
    },
    0,
    {
      action: "issue.parent",
      scope: key,
      target: `${key}#${child}`,
      detail: { parent, added: true },
    },
  );
}

/**
 * Remove every relation row that names this issue (0093), before the issue itself goes.
 *
 * Both directions, because both name the issue: the row where it was a child, and every
 * row where it was a parent. A child is orphaned rather than deleted — a subtask is work in
 * its own right, not a checklist item on its parent — and a parent's removal leaves its
 * children top-level, which is what the pane draws instead of a link to a number that no
 * longer resolves. Each removal is audited like the write that made it.
 */
export async function clearParentRows(
  c: ApiContext,
  deps: ApiDeps,
  key: string,
  repo: RepoStore,
  number: number,
): Promise<void> {
  for (const row of await repo.issueParents.list()) {
    if (row.childNumber !== number && row.parentNumber !== number) continue;
    await deleteWithAudit(c, deps, repo.issueParents, row.id, row.version, {
      action: "issue.parent",
      scope: key,
      target: `${key}#${row.childNumber}`,
      detail: { parent: row.parentNumber, added: false, deleted_issue: number },
    });
  }
}
