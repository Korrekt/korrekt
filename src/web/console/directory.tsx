import { FileIcon, FolderIcon } from "../file-icon";
import { Icon } from "../icons";
import type { RepoSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { ConsoleShell } from "./shell";
import { entryHref, pathHref, TreeRail, type TreeEntry, type TreeLevel } from "./tree";

/**
 * A directory in the same frame as everything else. The rail is still the tree (so a
 * reader can navigate without going back), the middle is the listing, the right is what
 * the directory contains. Opening `/blob/<ref>/<dir>` therefore stays in the console
 * instead of handing the reader to a different page.
 */
export function DirectoryConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  entries: TreeEntry[];
  levels: TreeLevel[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The tree read answered 5xx; the rail says so instead of showing an empty tree. */
  treeFailure?: PaneFailure;
  /** A directory between the root and this one could not be read. */
  partialTree?: string;
  /** The repository's branch names, for the rail's switch list; absent when unread. */
  branches?: string[];
  /** Write access: the bar offers New file and Upload only when a commit can land. */
  canWrite?: boolean;
  /**
   * The server stopped listing this directory. What is on screen is not all of it, and the
   * remainder cannot be counted — Enroute truncates the answer rather than paginate it — so
   * the pane says only what it knows.
   */
  truncated?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const dirs = props.entries.filter((entry) => entry.type === "dir").length;
  const files = props.entries.length - dirs;
  const parent = props.path.split("/").slice(0, -1).join("/");
  // The masthead already names the repository, one row above; repeating it here said
  // nothing about where in the repository you are. The bar is the path, the way the blob
  // console's bar is the file.
  const title = props.path ? `${props.path}/` : "/";

  return (
    <ConsoleShell
      rail={
        <>
          <TreeRail
            base={base}
            ref={props.ref}
            levels={props.levels}
            current={props.path}
            href={props.href}
            failure={props.treeFailure}
            partial={props.partialTree}
            branches={props.branches}
            branchKind="tree"
          />
        </>
      }
      bar={
        <>
          <h1
            class="mono"
            style="font-size: 14.5px; font-weight: 600"
            aria-label={props.path ? `Directory ${props.path}` : "Repository root"}
          >
            {title}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/commits/${props.ref}`}>
              <Icon name="history" size={15} />
              History
            </a>
            {props.canWrite ? (
              <>
                <a
                  class="btn btn--sm"
                  href={`${base}/upload/${props.ref}${props.path ? `/${pathHref(props.path)}` : ""}`}
                >
                  <Icon name="upload" size={15} />
                  Upload
                </a>
                <a
                  class="btn btn--sm btn--primary"
                  href={`${base}/new/${props.ref}${props.path ? `/${pathHref(props.path)}` : ""}`}
                >
                  <Icon name="plus" size={15} />
                  New file
                </a>
              </>
            ) : null}
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/tree/${props.ref}${props.path ? `/${pathHref(props.path)}` : ""}`}
            aria-current="page"
          >
            <Icon name="file" size={14} />
            Code
          </a>
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
        </>
      }
      list={
        props.entries.length === 0 ? (
          <PaneState what="This directory is empty." />
        ) : (
          <>
            {props.path ? (
              <a
                class="crow crow--file"
                href={`${base}/tree/${props.ref}${parent ? `/${pathHref(parent)}` : ""}`}
              >
                <FolderIcon size={16} />
                <span class="crow-title">..</span>
                <span class="crow-meta">Parent directory</span>
              </a>
            ) : null}
            {props.truncated ? (
              <p class="notice notice--warn console-note" role="status">
                <Icon name="circle-alert" size={16} />
                <span>
                  This directory is too large to list in full. The rows stop where the server
                  stopped, and the rest is not counted.
                </span>
              </p>
            ) : null}
            {props.entries.map((entry) => (
              <a class="crow crow--file" href={entryHref(base, props.ref, entry)}>
                {entry.type === "dir" ? (
                  <FolderIcon name={entry.name} size={16} />
                ) : (
                  <FileIcon name={entry.name} size={16} />
                )}
                <span class="crow-title">
                  {entry.name}
                  {entry.type === "dir" ? "/" : ""}
                </span>
                <span class="crow-meta">{entry.type === "dir" ? "Directory" : "File"}</span>
              </a>
            ))}
          </>
        )
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">Directory</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{dirs}</strong> {dirs === 1 ? "folder" : "folders"}
              </p>
              <p class="side-meta">
                <strong>{files}</strong> {files === 1 ? "file" : "files"}
              </p>
              <p class="side-meta">
                <strong>Ref</strong> <code>{props.ref}</code>
              </p>
              <p class="side-meta">
                <strong>Path</strong> <span class="mono">{props.path || "/"}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/commits/${props.ref}`}>
                  History
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.path || "/"}</span>
          <span class="sep">|</span>
          <span>
            {dirs} {dirs === 1 ? "folder" : "folders"} · {files} {files === 1 ? "file" : "files"} ·{" "}
            {props.ref}
          </span>
          {/* The slot exists to warn that nothing will save. With write access there is
          nothing to warn about — and "changes commit here" was a note left in the mock,
          not a sentence. */}
          {props.canWrite ? null : (
            <div class="cluster">
              <span>read-only console</span>
            </div>
          )}
        </>
      }
    />
  );
}
