import { ConflictError } from "../../../store/jsonl";
import type { CommentRecord, IssueRecord, PullRecord, RepoStore } from "../../../store/types";
import { putWithAudit, type ApiContext, type ApiDeps, type MutationAudit } from "../helpers";

export async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function numberParam(c: ApiContext, name = "number"): number | undefined {
  const value = Number(c.req.param(name));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export async function findIssueByKey(
  repo: RepoStore,
  key: string,
): Promise<IssueRecord | undefined> {
  return await repo.issues.get(key);
}

export async function mutateIssue(
  repo: RepoStore,
  number: number,
  change: (issue: IssueRecord) => IssueRecord | Promise<IssueRecord>,
  /**
   * When present, the write and its audit entry are one transaction (0013), as every
   * audited mutation in the store is. Absent means a plain compare-and-set: a change
   * that is not a mutation anybody audits has nothing to pair with.
   */
  audited?: {
    c: ApiContext;
    deps: ApiDeps;
    audit: (next: IssueRecord) => MutationAudit;
  },
): Promise<IssueRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.issues.get(String(number));
    if (!current) return undefined;

    const next = { ...(await change(current)), version: current.version + 1 };
    try {
      // Awaited inside the try: a version conflict arrives as a rejection, and this is
      // the catch that drives the retry.
      return audited
        ? await putWithAudit(
            audited.c,
            audited.deps,
            repo.issues,
            next,
            current.version,
            audited.audit(next),
          )
        : await repo.issues.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }

  throw new ConflictError(`issue ${number} kept changing`);
}

/**
 * `mutateIssue` for a comment (0099), with the same compare-and-set retry and an audit
 * entry inside the write when the caller passes one (0013).
 */
export async function mutateComment(
  repo: RepoStore,
  id: string,
  change: (comment: CommentRecord) => CommentRecord,
  audited?: {
    c: ApiContext;
    deps: ApiDeps;
    audit: (next: CommentRecord) => MutationAudit;
  },
): Promise<CommentRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.comments.get(id);
    if (!current) return undefined;

    const next = { ...change(current), version: current.version + 1 };
    try {
      return audited
        ? await putWithAudit(
            audited.c,
            audited.deps,
            repo.comments,
            next,
            current.version,
            audited.audit(next),
          )
        : await repo.comments.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }

  throw new ConflictError(`comment ${id} kept changing`);
}

export async function findPullByNumber(
  repo: RepoStore,
  number: number,
): Promise<PullRecord | undefined> {
  return (await repo.pulls.list()).find((pull) => pull.number === number);
}

/**
 * `mutateIssue` for the pull bucket, with the same compare-and-set guard (D7). The loop is
 * repeated rather than imported from `pulls.ts` because that module imports the label
 * helpers below; importing back would make the pair cyclic.
 */
async function mutatePull(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await findPullByNumber(repo, number);
    if (!current) return undefined;

    const next = { ...change(current), version: current.version + 1 };
    try {
      // Await inside the try: a conflict is a rejection, and the retry depends on it.
      return await repo.pulls.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }

  throw new ConflictError(`pull ${number} kept changing`);
}

/** Whichever bucket holds a number, tagged so the caller can pick the shape to answer in. */
export type IssueOrPull =
  { kind: "issue"; issue: IssueRecord } | { kind: "pull"; pull: PullRecord };

/**
 * Applies `change` to the issue holding the number, or to the pull when no issue does.
 * GitHub numbers issues and pull requests in one sequence and documents the label and
 * assignee routes under `/issues` as the ones a pull request uses too, so a 404 here
 * would break `gh pr edit --add-label` and `gh pr edit --add-assignee`.
 */
export async function onIssueOrPull(
  repo: RepoStore,
  number: number,
  change: {
    issue: (issue: IssueRecord) => IssueRecord;
    pull: (pull: PullRecord) => PullRecord;
  },
): Promise<IssueOrPull | undefined> {
  const issue = await mutateIssue(repo, number, change.issue);
  if (issue) return { kind: "issue", issue };

  const pull = await mutatePull(repo, number, change.pull);
  if (pull) return { kind: "pull", pull };
  return undefined;
}

export function labelsOf(record: IssueOrPull): string[] {
  return record.kind === "issue" ? record.issue.labels : (record.pull.labels ?? []);
}
