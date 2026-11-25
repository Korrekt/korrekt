import type { Stage13 } from "./chain";
import type { TreeEntry, TreeLevel } from "../console";
import type { PaneFailure } from "../panes";
import type { WebContext } from "./types";

export function treeRuntime(rt: Stage13) {
  const { apiAnswer, apiJson } = rt;
  /**
   * A ref may contain slashes (`edit/octocat-1`) and so may the path after it, so the URL
   * alone cannot say where one ends: the longest prefix of the remainder that names a ref
   * wins. Without this, a branch someone proposed an edit to is unreachable from the
   * console that produced it.
   */
  const refAndPath = async (
    c: WebContext,
    key: string,
    mode: string,
  ): Promise<{ ref: string; path: string }> => {
    const owner = c.req.param("owner") ?? "";
    const name = c.req.param("repo") ?? "";
    const marker = `/${owner}/${name}/${mode}/`;
    const at = c.req.path.indexOf(marker);
    const rest = at === -1 ? "" : c.req.path.slice(at + marker.length);
    const segments = rest
      .split("/")
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    if (segments.length === 0) return { ref: "main", path: "" };
    const first = { ref: segments[0]!, path: segments.slice(1).join("/") };
    if (segments.length === 1) return first;

    const refs = await apiJson<Array<{ ref: string }>>(c, `/repos/${key}/git/refs`);
    if (!refs) return first;
    const names = new Set(refs.map((entry) => entry.ref.replace(/^refs\/(?:heads|tags)\//, "")));
    for (let count = segments.length; count >= 1; count -= 1) {
      const candidate = segments.slice(0, count).join("/");
      if (names.has(candidate)) {
        return { ref: candidate, path: segments.slice(count).join("/") };
      }
    }
    return first;
  };

  /**
   * One level of a tree, read from the git tree API.
   *
   * Not `/contents`, which answers a directory as a bare array — GitHub's shape, with
   * nowhere to say that the server stopped listing. Enroute truncates a tree that is too
   * large rather than paginate it, so a listing that cannot carry `truncated` can only lie
   * by omission. The tree API carries it, and carries each entry's sha, which is how the
   * next level is named.
   */
  const readTreeLevel = async (c: WebContext, key: string, treeish: string, prefix = "") => {
    const answer = await apiAnswer<{
      tree: Array<{ path: string; type: string; sha: string }>;
      truncated: boolean;
    }>(c, `/repos/${key}/git/trees/${encodeURIComponent(treeish)}`);
    if (!answer.ok) return { ok: false as const, message: answer.message };
    // A tree's entries are named from the root of *that* tree, so a subtree's answer is
    // relative to it; the console addresses everything from the repository root.
    const absolute = (path: string) => (prefix === "" ? path : `${prefix}/${path}`);
    return {
      ok: true as const,
      entries: answer.data.tree.map((entry) => ({
        name: entry.path.slice(entry.path.lastIndexOf("/") + 1),
        path: absolute(entry.path),
        type: entry.type === "tree" ? ("dir" as const) : ("file" as const),
        sha: entry.sha,
      })),
      truncated: answer.data.truncated,
    };
  };

  /**
   * The rail's tree for one path: one read per level from the ref down, so the rail is
   * expanded exactly along the current path and every row links to what it names. The walk
   * also names the path itself, so a page learns whether it is a directory or a file from
   * the answer that draws its rail rather than from a second question.
   */
  const readTreePath = async (c: WebContext, key: string, ref: string, path: string) => {
    const segments = path.split("/").filter(Boolean);
    const levels: TreeLevel[] = [];
    let treeish = ref;
    let target: TreeEntry | undefined;
    let treeFailure: PaneFailure | undefined;
    let partialTree: string | undefined;

    for (let depth = 0; depth <= segments.length; depth += 1) {
      const answer = await readTreeLevel(c, key, treeish, segments.slice(0, depth).join("/"));
      if (!answer.ok) {
        if (depth === 0) treeFailure = { message: answer.message };
        else partialTree = "A folder above this path could not be read.";
        break;
      }
      levels.push({
        path: segments.slice(0, depth).join("/"),
        entries: answer.entries,
        ...(answer.truncated ? { truncated: true } : {}),
      });
      if (depth === segments.length) break;
      const next = answer.entries.find(
        (entry) => entry.path === segments.slice(0, depth + 1).join("/"),
      );
      if (!next) break;
      target = next;
      if (next.type !== "dir") break;
      treeish = next.sha;
    }

    return { levels, target, treeFailure, partialTree };
  };

  return { refAndPath, readTreeLevel, readTreePath };
}

export type TreeRuntime = ReturnType<typeof treeRuntime>;
