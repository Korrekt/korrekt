import { FileIcon } from "../file-icon";
import { Icon } from "../icons";
import { DiffView, RelativeTime, type RepoSummary } from "../pages";
import { ConsoleShell } from "./shell";
import { SignatureBadge, codeTabs, firstLine } from "./commits";
import { pathHref } from "./tree";

/**
 * One commit in the console: the changed files are the rail, the message and the patch are
 * the middle, and the commit's own facts are the record. The patch keeps the framework's
 * diff rows, so a commit looks like the files page of a pull request rather than a second
 * way of drawing a change.
 */
export function CommitConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  sha: string;
  message: string;
  author: string;
  date: string;
  files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
  diff?: string;
  signature?: { verified: boolean; login?: string | null };
}) {
  const base = `/${props.repo.full_name}`;
  const additions = props.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = props.files.reduce((sum, file) => sum + file.deletions, 0);
  const subject = firstLine(props.message);
  const body = props.message.split("\n").slice(1).join("\n").trim();

  return (
    <ConsoleShell
      wide
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">
              Files changed
              <span class="cluster">
                <span class="pill pill--plain">{props.files.length}</span>
              </span>
            </p>
            {props.files.length === 0 ? (
              <p class="muted small" style="padding: 6px var(--s3); margin: 0">
                No files changed.
              </p>
            ) : (
              props.files.map((file) => (
                <a class="rail-link" href={`${base}/blob/${props.sha}/${pathHref(file.filename)}`}>
                  <FileIcon name={file.filename} size={15} />
                  <span class="rail-path">{file.filename}</span>
                  <span class="n">{file.additions + file.deletions}</span>
                </a>
              ))
            )}
          </div>
        </>
      }
      bar={
        <>
          <h1>{subject || props.sha.slice(0, 7)}</h1>
          <span class="muted">
            {props.author} · <RelativeTime value={props.date} />
          </span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/tree/${props.sha}`}>
              <Icon name="file" size={15} />
              Browse files
            </a>
          </div>
        </>
      }
      tabs={codeTabs({ base, ref: props.sha, active: "history" })}
      listClass="commit"
      list={
        <>
          <div class="commit-view">
            <h2 class="commit-view__title">{subject}</h2>
            {body ? <pre class="commit-view__body">{body}</pre> : null}
            <p class="commit-view__meta">
              <code>{props.sha.slice(0, 7)}</code> · {props.author} ·{" "}
              <RelativeTime value={props.date} /> <SignatureBadge signature={props.signature} />
            </p>
          </div>
          <DiffView
            text={props.diff}
            empty="This commit has no diff to show: nothing changed, or it could not be read."
          />
        </>
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">Commit</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <code>{props.sha}</code>
              </p>
              <p class="side-meta">
                <strong>{props.author}</strong> <RelativeTime value={props.date} />
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">
              Changes
              <span class="cluster">
                <span class="pill pill--plain">{props.files.length}</span>
              </span>
            </h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <span class="diff-add">+{additions}</span>{" "}
                <span class="diff-del">−{deletions}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/tree/${props.sha}`}>
                  Browse files
                </a>
                <a class="btn btn--sm" href={`${base}/commits/${props.repo.default_branch}`}>
                  History
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.sha.slice(0, 7)}</span>
          <span class="sep">|</span>
          <span>
            {props.files.length} {props.files.length === 1 ? "file" : "files"} · +{additions} −
            {deletions}
          </span>
          <div class="cluster">
            <span>{props.author}</span>
          </div>
        </>
      }
    />
  );
}
