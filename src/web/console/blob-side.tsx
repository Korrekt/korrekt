import type { Child } from "hono/jsx";

import { Icon } from "../icons";
import { PaneState, type PaneFailure } from "../panes";
import { BLAME_RANGES_SHOWN, blameAuthor, type BlameRange } from "./blame";
import { pathHref } from "./tree";

/** One commit the blame attributes a line to, as the record pane names it. */
export interface BlobCommit {
  sha: string;
  message: string;
  who: string;
  date?: string;
}

/**
 * The blob's record pane: what the file is, who last touched its lines and what can be
 * done with it. A fragment of the shell's `side`, split out so one file stays readable;
 * the markup and the comments are the page's own.
 */
export function BlobSide(props: {
  base: string;
  ref: string;
  path: string;
  text: string | null;
  size: number;
  imageType?: string;
  binary: boolean;
  lines: string[];
  commits: BlobCommit[];
  blame: BlameRange[];
  blameFailure?: PaneFailure;
  href: string;
  rawHref: string;
  download: Child;
}) {
  const base = props.base;
  const binary = props.binary;
  const lines = props.lines;
  const commits = props.commits;
  const rawHref = props.rawHref;
  const download = props.download;
  return (
    <>
      <section class="con__sect">
        <h2 class="con__sect-head">File</h2>
        <div class="con__sect-body">
          {binary ? (
            <p class="side-meta">
              <strong>{props.imageType ? "Image" : "Binary"}</strong> · {props.size} bytes
            </p>
          ) : (
            <p class="side-meta">
              <strong>{lines.length}</strong> lines · {props.text?.length} bytes
            </p>
          )}
          <p class="side-meta">
            <strong>Ref</strong> <code>{props.ref}</code>
          </p>
          <p class="side-meta">
            <strong>Path</strong> <span class="mono">{props.path}</span>
          </p>
        </div>
      </section>
      {/* Blame is per line, so a binary blob has neither the section nor a read that
      could fill it. The file's own facts above are what the pane knows. */}
      {binary ? null : (
        <>
          {/* A failed read is already named in "Last touched", and blame is bounded by
          its own walk: the pane shows the ranges it was given and says nothing
          about line ranges it never saw. */}
          {props.blameFailure || props.blame.length === 0 ? null : (
            <section class="con__sect">
              <h2 class="con__sect-head">
                Blame
                <span class="cluster">
                  <a class="small" href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}>
                    Full blame
                  </a>
                </span>
              </h2>
              <div class="con__sect-body">
                {props.blame.slice(0, BLAME_RANGES_SHOWN).map((range) => (
                  <p class="side-meta">
                    <span>
                      {range.start_line === range.end_line
                        ? `line ${range.start_line}`
                        : `lines ${range.start_line}–${range.end_line}`}
                    </span>
                    <span>·</span>
                    {range.commit?.sha ? (
                      <a class="mono" href={`${base}/commit/${range.commit.sha}`}>
                        {range.commit.sha.slice(0, 7)}
                      </a>
                    ) : (
                      <span class="mono">—</span>
                    )}
                    <span>·</span>
                    <span>{blameAuthor(range)}</span>
                  </p>
                ))}
              </div>
            </section>
          )}
          <section class="con__sect">
            <h2 class="con__sect-head">
              Last touched
              <span class="cluster">
                <span class="pill pill--plain">{commits.length}</span>
              </span>
            </h2>
            <div class="con__sect-body">
              {props.blameFailure ? (
                // "No blame available" and "the blame could not be read" are different
                // sentences, and only one of them is true here.
                <PaneState
                  what="The blame could not be read."
                  failure={props.blameFailure}
                  retry={props.href}
                />
              ) : commits.length === 0 ? (
                <p class="muted small">No blame available for this path.</p>
              ) : (
                commits.map((commit) => (
                  <p class="side-meta">
                    <code>{commit.sha.slice(0, 7)}</code>
                    <span>{commit.message}</span>
                  </p>
                ))
              )}
            </div>
          </section>
        </>
      )}
      <section class="con__sect">
        <h2 class="con__sect-head">Actions</h2>
        <div class="con__sect-body">
          <div class="cluster">
            {binary ? (
              download
            ) : (
              <>
                <a class="btn btn--sm" href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}>
                  Blame
                </a>
                <a class="btn btn--sm" href={rawHref}>
                  Raw
                </a>
              </>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
