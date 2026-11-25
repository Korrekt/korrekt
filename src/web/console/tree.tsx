import type { Child } from "hono/jsx";

import { FileIcon, FolderIcon } from "../file-icon";
import { Icon } from "../icons";
import { PaneState, type PaneFailure } from "../panes";

export interface TreeEntry {
  name: string;
  path: string;
  type: "file" | "dir";
}

/**
 * One directory's children. `path` is the directory they sit in; `""` is the root. The
 * console reads one level per directory between the root and what it is showing, so the
 * rail can draw a tree that is expanded exactly along the current path.
 */
export interface TreeLevel {
  path: string;
  entries: TreeEntry[];
  /**
   * The server stopped listing this tree: Enroute refuses to answer a tree that is too
   * large in full, and the remainder is not knowable from what it sent. A level without
   * this flag is the whole level; a level with it is not, and the rail says so.
   */
  truncated?: boolean;
}

/** A path is segments of data: a space or a `#` in a file name is not a fragment. */
/** "1 line", not "1 lines": a one-line file is the common case in a new file. */
export function countedLines(count: number): string {
  return count === 1 ? "1 line" : `${count} lines`;
}

export function pathHref(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function entryHref(base: string, ref: string, entry: TreeEntry): string {
  return `${base}/${entry.type === "dir" ? "tree" : "blob"}/${ref}/${pathHref(entry.path)}`;
}

/** How many other branches the rail names before it stops and points at the full list. */
const BRANCHES_SHOWN = 8;

/**
 * The ref's other branches, each opening the same path on that branch. Switching branch is
 * navigation, not state the page is about, so a repository with no other branch draws no
 * group at all — an empty heading would claim there is somewhere to go when there is not.
 */
function BranchRail(props: {
  base: string;
  ref: string;
  path: string;
  /** What the same path is on another branch: a directory, or a file. */
  kind: "tree" | "blob";
  branches: string[];
}) {
  const names = [...props.branches].sort((a, b) => a.localeCompare(b));
  const others = names.filter((name) => name !== props.ref);
  if (others.length === 0) return null;
  const href = (branch: string) =>
    `${props.base}/${props.kind}/${branch}${props.path ? `/${pathHref(props.path)}` : ""}`;
  return (
    <div class="rail-section">
      <p class="rail-title">
        Branches
        <span class="cluster">
          <span class="pill pill--plain">{names.length}</span>
        </span>
      </p>
      {/* The current branch is only in this list when the ref is a branch; a blob opened
      by tag or sha has no row of its own to mark. */}
      {names.includes(props.ref) ? (
        <a class="rail-link" href={href(props.ref)} aria-current="page">
          <Icon name="branch" size={15} />
          {props.ref}
        </a>
      ) : null}
      {others.slice(0, BRANCHES_SHOWN).map((branch) => (
        <a class="rail-link" href={href(branch)}>
          <Icon name="branch" size={15} />
          {branch}
        </a>
      ))}
      {others.length > BRANCHES_SHOWN ? (
        <a class="rail-link" href={`${props.base}/branches`}>
          <Icon name="branch" size={15} />
          All branches
        </a>
      ) : null}
    </div>
  );
}

/**
 * The ref's tree, expanded along the path the reader is looking at: each level lists its
 * siblings, and only the directory that contains the next path segment is descended into.
 * That is what makes it navigable — every row is a link to the directory or file it names.
 */
export function TreeRail(props: {
  base: string;
  ref: string;
  levels: TreeLevel[];
  current: string;
  href: string;
  failure?: PaneFailure;
  /** A directory between the root and the current path could not be read. */
  partial?: string;
  /** The repository's branch names; absent when the read failed or was not made. */
  branches?: string[];
  /** What a branch switch opens: the file's or the directory's same path. */
  branchKind?: "tree" | "blob";
}) {
  const rows: Child[] = [];
  const walk = (depth: number) => {
    const level = props.levels[depth];
    if (!level) return;
    for (const entry of level.entries) {
      rows.push(
        <a
          class="rail-link"
          // Indent by depth rather than by padding the name with spaces, so a long name
          // is still a name and the rail keeps its own 12px inset.
          style={`padding-left: calc(var(--s3) + ${depth * 14}px)`}
          href={entryHref(props.base, props.ref, entry)}
          aria-current={entry.path === props.current ? "page" : undefined}
        >
          {entry.type === "dir" ? (
            <FolderIcon name={entry.name} size={15} />
          ) : (
            <FileIcon name={entry.name} size={15} />
          )}
          {entry.name}
        </a>,
      );
      if (entry.type === "dir" && props.levels[depth + 1]?.path === entry.path) walk(depth + 1);
    }
  };
  walk(0);

  return (
    <>
      <div class="rail-section">
        <p class="rail-title">
          Tree
          <span class="cluster">
            <span class="mono">{props.ref}</span>
          </span>
        </p>
        {props.failure ? (
          <PaneState
            what="The tree could not be read."
            failure={props.failure}
            retry={props.href}
          />
        ) : (
          rows
        )}
        {props.partial ? (
          <p class="muted small" style="padding: 6px var(--s3); margin: 0">
            {props.partial}
          </p>
        ) : null}
        {props.levels.some((level) => level.truncated) ? (
          <p class="muted small" style="padding: 6px var(--s3); margin: 0">
            This tree is too large to list in full; the rows stop before its end.
          </p>
        ) : null}
      </div>
      {props.branches && props.branchKind ? (
        <BranchRail
          base={props.base}
          ref={props.ref}
          path={props.current}
          kind={props.branchKind}
          branches={props.branches}
        />
      ) : null}
    </>
  );
}
