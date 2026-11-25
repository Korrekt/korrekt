import type { Stage20 } from "./chain";
import { isValidRefName } from "../../api/v3/git-data";
import type { RefJson, WebContext } from "./types";

export function refsRuntime(rt: Stage20) {
  const { apiJson } = rt;
  // ── creating, comparing and deleting refs ───────────────────────────────
  //
  // A branch or tag name is a path (`feature/widgets`), so the routes that name one take
  // a wildcard and decode it segment by segment. Every write goes to `/api/v3` (D19):
  // the compare view reads `/compare`, the forms post to `/git/refs`, and a refusal is
  // the API's status and sentence rather than a guess made here.

  /** The ref named by the rest of the path after `…/branches/` or `…/tags/`. */
  function refSuffix(c: WebContext, area: "branches" | "tags"): string {
    const marker = `/${c.req.param("owner")}/${c.req.param("repo")}/${area}/`;
    const index = c.req.path.indexOf(marker);
    if (index === -1) return "";
    return c.req.path
      .slice(index + marker.length)
      .split("/")
      .map((part) => decodeURIComponent(part))
      .join("/");
  }

  /** Everything a new ref may start from: the branches and tags the API lists. */
  async function refSources(c: WebContext, key: string) {
    const [branches, tags] = await Promise.all([
      apiJson<RefJson[]>(c, `/repos/${key}/branches`),
      apiJson<RefJson[]>(c, `/repos/${key}/tags`),
    ]);
    return {
      branches: branches ?? [],
      tags: tags ?? [],
      sources: [
        ...(branches ?? []).map((branch) => ({
          name: branch.name,
          sha: branch.commit.sha,
          group: "branch" as const,
        })),
        ...(tags ?? []).map((tag) => ({
          name: tag.name,
          sha: tag.commit.sha,
          group: "tag" as const,
        })),
      ],
    };
  }

  /**
   * Why a name is not a refname, in words a person can act on.
   *
   * `isValidRefName` is the API's authority and the last word below; this only names the
   * rule that was broken first, because the API's own "That ref name is not valid." is
   * the whole answer to a question the reader did not know they were asking.
   */
  function refNameProblem(kind: "branch" | "tag", name: string): string | undefined {
    const noun = kind === "branch" ? "branch" : "tag";
    if (name === "") return `A ${noun} name is required.`;
    if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) {
      return `A ${noun} name may not contain spaces, control characters, or any of ~ ^ : ? * [ \\ .`;
    }
    if (name.includes("..")) return `A ${noun} name may not contain "..".`;
    if (name.includes("@{")) return `A ${noun} name may not contain "@{".`;
    if (name.includes("//")) return `A ${noun} name may not contain "//".`;
    if (name.startsWith("/")) return `A ${noun} name may not start with "/".`;
    if (name.endsWith("/")) return `A ${noun} name may not end with "/".`;
    if (name.endsWith(".")) return `A ${noun} name may not end with ".".`;
    if (name.split("/").some((segment) => segment.endsWith(".lock"))) {
      return `No part of a ${noun} name may end with ".lock".`;
    }
    if (name.split("/").some((segment) => segment.startsWith("."))) {
      return `No part of a ${noun} name may start with ".".`;
    }
    const refname = `refs/${kind === "branch" ? "heads" : "tags"}/${name}`;
    if (!isValidRefName(refname)) return `That is not a valid ${noun} name.`;
    return undefined;
  }

  return { refSuffix, refSources, refNameProblem };
}

export type RefsRuntime = ReturnType<typeof refsRuntime>;
