import { highlightLines, languageFor } from "../../lib/highlight";
import { Icon } from "../icons";
import type { RepoSummary } from "../pages";
import type { PaneFailure } from "../panes";
import { blameAuthor, type BlameRange } from "./blame";
import { BlobSide, type BlobCommit } from "./blob-side";
import { ConsoleShell } from "./shell";
import { countedLines, pathHref, TreeRail, type TreeLevel } from "./tree";

/**
 * The same contract on a file. The rail is the tree of the ref, the middle is the file,
 * the right is who last touched the visible lines. This is the test that the console is a
 * view rather than a list layout: the middle pane is code, and nothing else about the
 * frame changes.
 *
 * A blob that is not text keeps the frame, the tabs and the facts, but not the code
 * gutter: there are no lines to number, and no blame worth offering — blame is the last
 * commit for each *visible line*, and every "line" of a PNG decodes to the same run of
 * U+FFFD. So the blame read, the Blame tab and the blame sections exist only for text,
 * while History stays: it is the ref's history and has nothing to say about the
 * bytes. An image is previewed from the same raw URL the Download points at; anything
 * else is named as binary and offered as a download, never decoded into a fake pane.
 */
export function BlobConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  /** The blob decoded as text, or null when `isTextBlob` says it is not text. */
  text: string | null;
  /** The blob's size in bytes; text length is characters and a binary has no text. */
  size: number;
  /** The content type of a raster image the raw URL can hand the browser; SVG is not one. */
  imageType?: string;
  levels: TreeLevel[];
  blame: BlameRange[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The tree read answered 5xx; the rail says so instead of showing an empty tree. */
  treeFailure?: PaneFailure;
  /** A directory between the root and this file could not be read. */
  partialTree?: string;
  /** The repository's branch names, for the rail's switch list; absent when unread. */
  branches?: string[];
  /** The blame read answered 5xx; the record pane says so instead of "no blame". */
  blameFailure?: PaneFailure;
  /** Write access to the repository; the bar offers Edit only when the commit can land. */
  canWrite?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const rawHref = `${base}/raw/${props.ref}/${pathHref(props.path)}`;
  const binary = props.text === null;
  const lines = props.text === null ? [] : props.text.split("\n");
  const highlighted =
    props.text === null ? [] : highlightLines(props.text, languageFor(props.path));
  // Distinct commits, newest first, capped: the pane is a summary, not a history page.
  const commits: BlobCommit[] = [];
  const seen = new Set<string>();
  for (const range of props.blame) {
    const sha = range.commit?.sha ?? "";
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    commits.push({
      sha,
      message:
        (range.commit?.message ?? range.commit?.commit?.message ?? "—").split("\n")[0] ?? "—",
      who: blameAuthor(range),
      date: range.commit?.author?.date ?? range.commit?.commit?.author?.date,
    });
    if (commits.length === 6) break;
  }

  const download = (
    <a class="btn btn--sm" href={rawHref} download>
      Download
    </a>
  );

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
            branchKind="blob"
          />
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {props.path}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            {binary ? (
              download
            ) : (
              <a class="btn btn--sm" href={rawHref}>
                Raw
              </a>
            )}
            {props.canWrite ? (
              <>
                <a
                  class="btn btn--sm btn--quiet"
                  href={`${base}/delete/${props.ref}/${pathHref(props.path)}`}
                >
                  <Icon name="trash" size={15} />
                  Delete
                </a>
                {/* The editor refuses a binary blob, so offering Edit would be a button
                that cannot do what it says. Delete still can. */}
                {binary ? null : (
                  <a
                    class="btn btn--sm btn--primary"
                    href={`${base}/edit/${props.ref}/${pathHref(props.path)}`}
                  >
                    <Icon name="pencil" size={14} />
                    Edit
                  </a>
                )}
              </>
            ) : null}
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/blob/${props.ref}/${pathHref(props.path)}`}
            aria-current="page"
          >
            <Icon name="file" size={14} />
            Code
          </a>
          {binary ? null : (
            <a class="console-tab" href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}>
              <Icon name="history" size={14} />
              Blame
            </a>
          )}
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
          {/* Find is a state of this pane, not a place: a tab would navigate away from
          the lines it is meant to search. The mock puts it at the right end of the
          strip, where the eye lands after reading the file. console.js walks the
          lines already rendered; without it the field is inert and the code is
          unchanged. */}
          {binary ? null : (
            <label class="console-find" data-find-in-file hidden>
              <Icon name="search" size={14} />
              <input
                type="search"
                placeholder="Find in file"
                aria-label="Find in file"
                data-find-input
              />
              <output class="console-find__count" data-find-count aria-live="polite" />
            </label>
          )}
        </>
      }
      listClass={binary ? undefined : "code"}
      list={
        binary ? (
          props.imageType ? (
            <div class="console-note">
              <div class="card">
                <div class="card__body card__body--tight">
                  <div class="code__preview">
                    <img src={rawHref} alt={`${props.path} (${props.imageType})`} />
                  </div>
                </div>
                <div class="card__foot">
                  <span class="side-meta" style="margin-right: auto">
                    {props.imageType} · {props.size} bytes
                  </span>
                  {download}
                </div>
              </div>
            </div>
          ) : (
            <div class="notice console-note" role="status">
              <Icon name="file" size={18} />
              <div style="flex: 1">
                <strong>Binary file</strong>
                <p class="side-meta" style="margin: var(--s1) 0 0">
                  {props.size} bytes · no preview for this file type
                </p>
              </div>
              {download}
            </div>
          )
        ) : (
          <>
            {lines.map((line, index) => (
              <div class="code__line">
                <span>{index + 1}</span>
                <code
                  dangerouslySetInnerHTML={{
                    __html: line === "" ? " " : (highlighted[index] ?? " "),
                  }}
                />
              </div>
            ))}
          </>
        )
      }
      side={
        <BlobSide
          base={base}
          ref={props.ref}
          path={props.path}
          text={props.text}
          size={props.size}
          imageType={props.imageType}
          binary={binary}
          lines={lines}
          commits={commits}
          blame={props.blame}
          blameFailure={props.blameFailure}
          href={props.href}
          rawHref={rawHref}
          download={download}
        />
      }
      foot={
        <>
          <span class="mono">{props.path}</span>
          <span class="sep">|</span>
          <span>
            {binary ? `${props.size} bytes` : countedLines(lines.length)} · {props.ref}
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
