import type { RepositoryMeta, Visibility } from "../../../store/types";
import { apiError, type ApiDeps } from "../helpers";

export async function readJson(
  c: Parameters<typeof apiError>[0],
): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** What a visibility write stores: the ladder, and the boolean a rollback would read. */
export function withVisibility(
  visibility: Visibility,
): Pick<RepositoryMeta, "visibility" | "private"> {
  return { visibility, private: visibility !== "public" };
}

export function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * The trunk rule every new repository gets: the default branch moves only through a pull
 * request, never by a force-push or a delete.
 */
export async function bootstrapDefaultProtection(
  deps: Pick<ApiDeps, "store">,
  key: string,
  defaultBranch: string,
): Promise<void> {
  const protections = deps.store.repo(key).protections;
  const pattern = `refs/heads/${defaultBranch}`;
  if (await protections.has(pattern)) return;
  await protections.put(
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

/** `null` means the request is not a set of topics; an empty array is legitimate. */
export function normaliseTopics(input: unknown[]): string[] | null {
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
