import { ConflictError } from "../../../store/jsonl";
import type { AuditRecord, PullRecord, RepoStore } from "../../../store/types";
import { visibilityOf, type Visibility } from "../../../store/types";
import { recordAudit } from "../../../lib/audit";
import { putWithAudit, type ApiDeps, type ApiContext } from "../helpers";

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

export function pullNumber(c: ApiContext): number | undefined {
  const raw = (c.req.param("number") ?? "").replace(/\.(diff|patch)$/, "");
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export function pullSuffix(c: ApiContext): "diff" | "patch" | undefined {
  const raw = c.req.param("number") ?? "";
  if (raw.endsWith(".diff")) return "diff";
  if (raw.endsWith(".patch")) return "patch";
  const accept = c.req.header("accept") ?? "";
  if (accept.includes("vnd.github") && accept.includes("diff")) return "diff";
  if (accept.includes("vnd.github") && accept.includes("patch")) return "patch";
  return undefined;
}

function branchNameOf(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

export async function findPull(repo: RepoStore, number: number): Promise<PullRecord | undefined> {
  return await repo.pulls.get(String(number));
}

export async function mutatePull(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await findPull(repo, number);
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

/**
 * A compare-and-set change that also records itself, retried as one unit.
 *
 * The audit row is built from the record the write actually produced, so a retry cannot
 * describe a version that lost the race (0038).
 */
export async function mutatePullWithAudit(
  deps: ApiDeps,
  repo: RepoStore,
  key: string,
  number: number,
  change: (pull: PullRecord) => PullRecord,
  audit: (pull: PullRecord) => AuditRecord,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await findPull(repo, number);
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1 };
    try {
      const store = deps.store as {
        putWithAudit?: (
          collection: RepoStore["pulls"],
          record: PullRecord,
          expectedVersion: number | undefined,
          entry: AuditRecord,
        ) => Promise<PullRecord>;
      };
      if (store.putWithAudit) {
        return await store.putWithAudit(repo.pulls, next, current.version, audit(next));
      }
      const written = await repo.pulls.put(next, current.version);
      await recordAudit(deps.store, audit(next));
      return written;
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`pull ${number} kept changing`);
}

export async function branchSha(
  deps: ApiDeps,
  key: string,
  branch: string,
): Promise<string | undefined> {
  const { refs } = await deps.enroute.listRefs(key, [`refs/heads/${branch}`]);
  return refs.find((ref) => ref.name === `refs/heads/${branch}`)?.objectId;
}

/**
 * The repository stub inside a pull's head and base. GitHub asks two questions — the
 * boolean and the ladder — and a client that reads the wrong one should not disagree
 * with the repository it points at.
 */
export async function repositoryStubVisibility(
  deps: ApiDeps,
  key: string,
): Promise<{ private: boolean; visibility: Visibility }> {
  const meta = await deps.store.repositories.get(key);
  const visibility: Visibility = meta ? visibilityOf(meta) : "organisation";
  return { private: visibility !== "public", visibility };
}
