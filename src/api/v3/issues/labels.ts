import type { LabelRecord } from "../../../store/types";
import { apiUrl, nodeId, numericId, type ApiDeps } from "../helpers";

/** Exported for the importer (0068), which must normalise a source's colour the same way. */
export function labelColour(value: unknown): string {
  const raw = typeof value === "string" ? value.replace(/^#/, "") : "";
  return /^[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : "ededed";
}

export function labelJson(deps: ApiDeps, key: string, label: LabelRecord): Record<string, unknown> {
  return {
    id: numericId(`label:${key}:${label.name}`),
    node_id: nodeId("Label", `${key}#${label.name}`),
    url: apiUrl(deps, `/repos/${key}/labels/${encodeURIComponent(label.name)}`),
    name: label.name,
    color: label.color,
    default: false,
    description: label.description || null,
  };
}
