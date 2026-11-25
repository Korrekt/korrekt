import { Icon } from "../icons";
import { RelativeTime, type RepoSummary } from "../pages";
import { PaneState } from "../panes";
import { ConsoleShell } from "./shell";

export interface CommitSummaryRow {
  sha: string;
  message: string;
  author: string;
  date: string;
  /** 0086. Present only when the commit carries a signature; absent is "unsigned". */
  signature?: { verified: boolean; login?: string | null };
}

export const firstLine = (message: string) => message.split("\n")[0] ?? "";

/**
 * A signature, as a badge (0086).
 *
 * Three states, and the third has no badge: verified names the account whose key signed it,
 * a signature that did not verify says so, and an unsigned commit says nothing at all —
 * most commits are unsigned and a badge on all of them would be noise.
 */
export function SignatureBadge(props: {
  signature?: { verified: boolean; login?: string | null };
}) {
  if (!props.signature) return null;
  if (props.signature.verified) {
    return (
      <span
        class="pill pill--open"
        title={
          props.signature.login
            ? `Signed by @${props.signature.login}`
            : "Signed with a key registered on an account here"
        }
      >
        <Icon name="shield" size={13} />
        Verified
      </span>
    );
  }
  return (
    <span class="pill pill--fail" title="The signature does not verify against a key on file">
      Unverified
    </span>
  );
}

export function codeTabs(props: { base: string; ref: string; active: "code" | "history" }) {
  return (
    <>
      <a
        class="console-tab"
        href={`${props.base}/tree/${props.ref}`}
        aria-current={props.active === "code" ? "page" : undefined}
      >
        <Icon name="file" size={14} />
        Code
      </a>
      <a
        class="console-tab"
        href={`${props.base}/commits/${props.ref}`}
        aria-current={props.active === "history" ? "page" : undefined}
      >
        <Icon name="clock" size={14} />
        History
      </a>
    </>
  );
}

/** The ref a history belongs to, and the way out to the branches it is one of. */
function RefRail(props: { base: string; ref: string; active?: boolean }) {
  return (
    <div class="rail-section">
      <p class="rail-title">Ref</p>
      <a
        class="rail-link"
        href={`${props.base}/commits/${props.ref}`}
        aria-current={props.active ? "page" : undefined}
      >
        <Icon name="branch" size={15} />
        {props.ref}
      </a>
      <a class="rail-link" href={`${props.base}/branches`}>
        <Icon name="branch" size={15} />
        All branches
      </a>
    </div>
  );
}

/**
 * A ref's history in the console. The middle pane is one dense row per commit: the commit
 * glyph, the abbreviation a person quotes, the subject, who, and when. The row is the
 * link, so the whole list is navigable without a table.
 */
export function CommitsConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  commits: CommitSummaryRow[];
}) {
  const base = `/${props.repo.full_name}`;
  const newest = props.commits[0];

  return (
    <ConsoleShell
      rail={
        <>
          <RefRail base={base} ref={props.ref} active />
        </>
      }
      bar={
        <>
          <h1>Commits</h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/tree/${props.ref}`}>
              <Icon name="file" size={15} />
              Browse files
            </a>
          </div>
        </>
      }
      tabs={codeTabs({ base, ref: props.ref, active: "history" })}
      list={
        props.commits.length === 0 ? (
          <PaneState what="This branch has no commits." />
        ) : (
          props.commits.map((commit) => (
            <a class="crow" href={`${base}/commit/${commit.sha}`}>
              <Icon name="commit" size={16} />
              <span class="num">{commit.sha.slice(0, 7)}</span>
              <span class="crow-title">{firstLine(commit.message)}</span>
              <span class="crow-meta">{commit.author}</span>
              <SignatureBadge signature={commit.signature} />
              <span class="crow-meta">
                <RelativeTime value={commit.date} />
              </span>
            </a>
          ))
        )
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">Ref</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{props.ref}</strong>
              </p>
              <p class="side-meta">
                <strong>{props.commits.length}</strong>{" "}
                {props.commits.length === 1 ? "commit" : "commits"}
              </p>
            </div>
          </section>
          {newest ? (
            <section class="con__sect">
              <h2 class="con__sect-head">Latest</h2>
              <div class="con__sect-body">
                <p class="side-meta">
                  <code>{newest.sha.slice(0, 7)}</code>
                  <span>{firstLine(newest.message)}</span>
                </p>
                <p class="side-meta">
                  <strong>{newest.author}</strong> <RelativeTime value={newest.date} />
                </p>
              </div>
            </section>
          ) : null}
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/tree/${props.ref}`}>
                  Browse files
                </a>
                <a class="btn btn--sm" href={`${base}/branches`}>
                  Branches
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.ref}</span>
          <span class="sep">|</span>
          <span>
            {props.commits.length} {props.commits.length === 1 ? "commit" : "commits"}
          </span>
          <div class="cluster">
            <span>newest first</span>
          </div>
        </>
      }
    />
  );
}
