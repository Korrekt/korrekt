import type { LabelRecord, RepoStore } from "../../../store/types";
import { type ApiDeps } from "../helpers";

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      if (typeof item === "object" && item !== null && "name" in item) {
        const name = (item as { name?: unknown }).name;
        return typeof name === "string" ? name : "";
      }
      return "";
    })
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function normaliseLabels(
  deps: ApiDeps,
  repo: RepoStore,
  key: string,
  names: string[],
): Promise<string[]> {
  const result: string[] = [];

  for (const requested of names) {
    const existing = (await repo.labels.list()).find(
      (label) => label.name.toLowerCase() === requested.toLowerCase(),
    );

    if (existing) {
      result.push(existing.name);
      continue;
    }

    // GitHub refuses an unknown label. Creating one with a neutral colour is
    // friendlier for a single-operator forge and keeps `gh issue create
    // --label` working without a separate setup step.
    const label: LabelRecord = {
      id: requested,
      name: requested,
      color: "ededed",
      description: "",
      version: 1,
    };
    await repo.labels.put(label, 0);
    result.push(label.name);
  }

  return [...new Set(result)];
}
