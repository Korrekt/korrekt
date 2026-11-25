import type { EnrouteRef } from "../../../enroute/api/refs";
import { apiUrl, nodeId, type ApiDeps } from "../helpers";

export function refJson(deps: ApiDeps, key: string, ref: EnrouteRef): Record<string, unknown> {
  return {
    ref: ref.name,
    node_id: nodeId("Ref", ref.name),
    url: apiUrl(deps, `/repos/${key}/git/refs/${ref.name.replace(/^refs\//, "")}`),
    object: {
      type: "commit",
      sha: ref.objectId,
      url: apiUrl(deps, `/repos/${key}/git/commits/${ref.objectId}`),
    },
  };
}

export function protectedRef(protections: Array<{ pattern: string }>, refname: string): boolean {
  return protections.some((rule) =>
    rule.pattern.endsWith("*")
      ? refname.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === refname,
  );
}

/**
 * The parts of `git check-ref-format` that a caller gets wrong: `..`, a trailing `/` or
 * `.lock`, a path segment starting with `.`, `@{`, and the characters git reserves. A
 * permissive regex here would let a name through that git itself then refuses, and the
 * error would arrive from the wrong layer.
 */
export function isValidRefName(name: string): boolean {
  if (!name.startsWith("refs/heads/") && !name.startsWith("refs/tags/")) return false;
  if (name.endsWith("/") || name.endsWith(".") || name.includes("..")) return false;
  if (name.includes("@{") || name.includes("//")) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return false;
  return name
    .slice("refs/".length)
    .split("/")
    .every(
      (segment) => segment.length > 0 && !segment.startsWith(".") && !segment.endsWith(".lock"),
    );
}
