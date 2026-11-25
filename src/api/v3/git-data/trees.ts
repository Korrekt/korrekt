import type { TreeEntry } from "../../../enroute/api/objects";
import { htmlUrl, resolveRef, type ApiDeps } from "../helpers";

interface TreeLevel {
  sha: string;
  /** The branch or tag `treeish` named, or the object id when it named none. */
  ref: string;
  /** Everything the walk returned, named from the root of the tree it read. */
  walk: TreeEntry[];
  /** The entries one level under `path`, named from that same root. */
  entries: TreeEntry[];
  truncated: boolean;
}

export function treeMode(kind: "blob" | "tree"): string {
  return kind === "tree" ? "040000" : "100644";
}

export function fileUrl(deps: ApiDeps, key: string, ref: string, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return htmlUrl(deps, `/${key}/blob/${ref}/${encoded}`);
}

/**
 * One directory, read once for `GET /git/trees/:sha` and for `GET /contents`.
 *
 * `ListTree` walks every path under the tree it was given and names each from that tree's
 * root, breadth first (`proto/enroute/api/v1alpha1/object.proto`), so the entries one level
 * under `path` are a selection from one answer rather than a second request. The
 * `truncated` on that answer belongs to every listing drawn from it: the entries are then a
 * prefix of the tree rather than the whole of it, and a caller that draws them anyway has
 * to say so. Two renderings of one directory is how the two would come to disagree.
 */
export async function readTreeLevel(
  deps: ApiDeps,
  key: string,
  treeish: string | undefined,
  path = "",
): Promise<TreeLevel | undefined> {
  const resolved = await resolveRef(deps, key, treeish);
  if (!resolved) return undefined;

  const tree = await deps.enroute.listTree(key, resolved.sha);
  const prefix = path === "" ? "" : `${path}/`;
  const entries = tree.entries.filter(
    (entry) => entry.path.startsWith(prefix) && !entry.path.slice(prefix.length).includes("/"),
  );

  return {
    sha: resolved.sha,
    ref: resolved.name,
    walk: tree.entries,
    entries,
    truncated: tree.truncated,
  };
}
