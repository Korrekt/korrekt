import { MarkdownEditor } from "../markdown-editor";
import { DiffView } from "./diff";
import { PageHeader } from "./page-layout";
import type { RepoSummary } from "./visibility";

/**
 * `base...head`: what a branch adds on top of another, as GitHub's compare view shows it.
 * The pull-request form lives here with both refs already filled in, so "compare" turns
 * into "propose" without retyping them.
 */
export function ComparePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  base: string;
  head: string;
  status: string;
  ahead: number;
  commits: Array<{
    sha: string;
    commit: { message: string; author: { name: string; date: string } };
  }>;
  files: Array<{ filename: string; status: string }>;
  /** The patch, rendered the same way `/commit/:sha` renders one. */
  diff?: string;
  canWrite: boolean;
  /** Bare `/compare` has no head yet; the ref picker is built from these. */
  branches?: Array<{ name: string }>;
}) {
  const base = `/${props.repo.full_name}`;
  const same = props.status === "identical";

  // GitHub's empty compare is a picker, not an error: the base defaults to the default
  // branch and the head is the reader's to choose.
  if (!props.head) {
    return (
      <>
        <PageHeader
          title="Comparing changes"
          description={`Choose two branches to see what changed. ${props.base} is the base.`}
          actions={
            <a class="btn" href={`${base}/branches`}>
              All branches
            </a>
          }
        />
        <section class="card">
          <div class="card__body">
            <form class="form" method="get" action={`${base}/compare`}>
              <div class="field-row">
                <label class="field">
                  <span class="field__label">Base branch</span>
                  <select class="select" name="base">
                    {(props.branches ?? []).map((branch) => (
                      <option value={branch.name} selected={branch.name === props.base}>
                        {branch.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label class="field">
                  <span class="field__label">Compare branch</span>
                  <select class="select" name="head">
                    <option value="">Choose a branch</option>
                    {(props.branches ?? [])
                      .filter((branch) => branch.name !== props.base)
                      .map((branch) => (
                        <option value={branch.name}>{branch.name}</option>
                      ))}
                  </select>
                </label>
              </div>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Compare
                </button>
              </div>
            </form>
          </div>
        </section>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Comparing changes"
        description={
          same
            ? "These refs point at the same commit, so there is nothing to compare."
            : props.status === "behind"
              ? `${props.head} is behind ${props.base}: there are no new commits to take.`
              : props.status === "diverged"
                ? `${props.head} has diverged from ${props.base}: showing what it adds on top of the shared commit.`
                : `${props.head} is ${props.ahead} commit${props.ahead === 1 ? "" : "s"} ahead of ${props.base}.`
        }
        actions={
          <a class="btn" href={`${base}/branches`}>
            All branches
          </a>
        }
      />
      <p class="compare-heads">
        <code>{props.base}</code> <span class="muted">...</span> <code>{props.head}</code>
      </p>

      {same || props.ahead === 0 ? null : (
        <section class="card row-gap-lg">
          <div class="card__head">
            <h2 class="card__title">Open a pull request</h2>
            <div class="cluster">
              <span class="muted small">
                From <code>{props.head}</code> into <code>{props.base}</code>
              </span>
            </div>
          </div>
          <div class="card__body">
            <form method="post" action={`${base}/pulls`} class="form">
              <input type="hidden" name="base" value={props.base} />
              <input type="hidden" name="head" value={props.head} />
              <label class="field">
                <span class="field__label">Title</span>
                <input class="input" name="title" required placeholder="What does this change?" />
              </label>
              <div class="field">
                <label class="field__label" for="compare-body">
                  Description
                </label>
                <MarkdownEditor
                  id="compare-body"
                  name="body"
                  rows={5}
                  placeholder="Why does it change?"
                />
              </div>
              <div class="form__actions">
                <button class="btn btn--primary" type="submit">
                  Compare &amp; pull request
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {props.commits.length > 0 ? (
        <section class="card">
          <div class="card__head">
            <h2 class="card__title">Commits</h2>
            <div class="cluster">
              <span class="muted small">
                {props.commits.length} {props.commits.length === 1 ? "commit" : "commits"}
              </span>
            </div>
          </div>
          <ul class="list">
            {props.commits.map((commit) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/commit/${commit.sha}`}>
                      {commit.commit.message.split("\n")[0]}
                    </a>
                  </div>
                  <div class="list__meta">
                    {commit.commit.author.name} · {commit.commit.author.date.slice(0, 10)}
                  </div>
                </div>
                <div class="list__end">
                  <code class="sha">{commit.sha.slice(0, 7)}</code>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {props.files.length > 0 ? (
        <section class="card">
          <div class="card__head">
            <h2 class="card__title">Files changed</h2>
            <div class="cluster">
              <span class="muted small">
                {props.files.length} {props.files.length === 1 ? "file" : "files"}
              </span>
            </div>
          </div>
          <ul class="list">
            {props.files.map((file) => (
              <li class="list__row">
                <span
                  class={`pill ${
                    file.status === "added"
                      ? "pill--open"
                      : file.status === "removed"
                        ? "pill--fail"
                        : "pill--warn"
                  }`}
                >
                  {file.status}
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <code>{file.filename}</code>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!same && props.ahead > 0 ? (
        <section class="card row-gap-lg">
          <div class="card__head">
            <h2 class="card__title">Changes</h2>
            <div class="cluster">
              <span class="muted small">
                {props.head} against {props.base}
              </span>
            </div>
          </div>
          <div class="card__body">
            <DiffView
              text={props.diff}
              empty="These refs have no text change to show: nothing changed, or the patch could not be read."
            />
          </div>
        </section>
      ) : null}
    </>
  );
}
