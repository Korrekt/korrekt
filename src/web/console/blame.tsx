import { highlightLines, languageFor } from "../../lib/highlight";
import { Icon } from "../icons";
import type { RepoSummary } from "../pages";
import type { PaneFailure } from "../panes";
import { ConsoleShell } from "./shell";
import { countedLines, pathHref, TreeRail, type TreeLevel } from "./tree";

export interface BlameRange {
  start_line: number;
  end_line: number;
  commit: {
    sha?: string;
    /** The blame endpoint flattens the commit: message and author sit at this level. */
    message?: string;
    author?: { login?: string; name?: string; date?: string } | null;
    commit?: { message?: string; author?: { name?: string; date?: string } };
  };
}

/** Who blame attributes a range to: the login when it has one, the recorded name otherwise. */
export function blameAuthor(range: BlameRange): string {
  return (
    range.commit?.author?.login ??
    range.commit?.author?.name ??
    range.commit?.commit?.author?.name ??
    "unknown"
  );
}

/** Ranges the record pane names before it hands the reader to the full blame page. */
export const BLAME_RANGES_SHOWN = 6;

export interface BlameLine {
  line_number: number;
  content: string;
  commit_sha: string;
  commit: { author: { name: string; date: string } };
}

/**
 * Blame is a mode of the file, not a separate page (0062). The rail stays the ref's tree
 * and the middle is still one line per row; only the gutter changes from a number to the
 * commit that last touched the line. Consecutive lines from one commit name it once, so a
 * range reads as a range.
 */
export function BlameConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  lines: BlameLine[];
  levels: TreeLevel[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  treeFailure?: PaneFailure;
  partialTree?: string;
  /** The repository's branch names, for the rail's switch list; absent when unread. */
  branches?: string[];
}) {
  const base = `/${props.repo.full_name}`;
  const highlighted = highlightLines(
    props.lines.map((line) => line.content).join("\n"),
    languageFor(props.path),
  );
  const commits = new Map<string, { who: string; date: string; count: number }>();
  for (const line of props.lines) {
    const entry = commits.get(line.commit_sha) ?? {
      who: line.commit.author.name,
      date: line.commit.author.date,
      count: 0,
    };
    entry.count += 1;
    commits.set(line.commit_sha, entry);
  }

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
            <a class="btn btn--sm" href={`${base}/raw/${props.ref}/${pathHref(props.path)}`}>
              Raw
            </a>
          </div>
        </>
      }
      tabs={
        <>
          <a class="console-tab" href={`${base}/blob/${props.ref}/${pathHref(props.path)}`}>
            <Icon name="file" size={14} />
            Code
          </a>
          <a
            class="console-tab"
            href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}
            aria-current="page"
          >
            <Icon name="history" size={14} />
            Blame
          </a>
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
        </>
      }
      listClass="code code--blame"
      list={props.lines.map((line, index) => (
        <div class="code__line">
          <span class="blame__who">
            {index === 0 || props.lines[index - 1]?.commit_sha !== line.commit_sha
              ? `${line.commit_sha.slice(0, 7)} ${line.commit.author.name}`
              : ""}
          </span>
          <span>{line.line_number}</span>
          <code
            dangerouslySetInnerHTML={{
              __html: line.content === "" ? " " : (highlighted[index] ?? " "),
            }}
          />
        </div>
      ))}
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">File</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{props.lines.length}</strong> lines
              </p>
              <p class="side-meta">
                <strong>Ref</strong> <code>{props.ref}</code>
              </p>
              <p class="side-meta">
                <strong>Path</strong> <span class="mono">{props.path}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">
              Commits
              <span class="cluster">
                <span class="pill pill--plain">{commits.size}</span>
              </span>
            </h2>
            <div class="con__sect-body">
              {[...commits.entries()].map(([sha, commit]) => (
                <p class="side-meta">
                  <code>{sha.slice(0, 7)}</code>
                  <span>
                    {commit.who} · {commit.count} {commit.count === 1 ? "line" : "lines"}
                  </span>
                </p>
              ))}
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/blob/${props.ref}/${pathHref(props.path)}`}>
                  Code
                </a>
                <a class="btn btn--sm" href={`${base}/raw/${props.ref}/${pathHref(props.path)}`}>
                  Raw
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.path}</span>
          <span class="sep">|</span>
          <span>
            {countedLines(props.lines.length)} · {props.ref}
          </span>
          <div class="cluster">
            <span>read-only console</span>
          </div>
        </>
      }
    />
  );
}
