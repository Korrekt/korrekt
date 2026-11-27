import { Icon } from "../icons";
import { MarkdownEditor } from "../markdown-editor";
import { DiffFileView, parseUnifiedDiff } from "./diff";
import type { InlineThread } from "./diff-threads";
import { Empty } from "./markdown";
import { FormPage, PageHeader } from "./page-layout";
import { RelativeTime } from "./time";
import type { RepoSummary } from "./visibility";

export function NewPullPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  branches: Array<{ name: string }>;
  /** `.github/PULL_REQUEST_TEMPLATE.md`, when the repository has one (0083). */
  template?: string;
}) {
  return (
    <FormPage
      title="New pull request"
      description={`From a branch in ${props.repo.full_name} into another. The reviews it needs are decided by the base branch.`}
    >
      <form method="post" action={`/${props.repo.full_name}/pulls`} class="form">
        <div class="field-row">
          <label class="field">
            <span class="field__label">Base branch</span>
            <select class="select" name="base">
              {props.branches.map((branch) => (
                <option value={branch.name} selected={branch.name === props.repo.default_branch}>
                  {branch.name}
                </option>
              ))}
            </select>
            <span class="field__hint">What the change lands on.</span>
          </label>
          <label class="field">
            <span class="field__label">Compare branch</span>
            <select class="select" name="head">
              {props.branches.map((branch) => (
                <option value={branch.name} selected={branch.name !== props.repo.default_branch}>
                  {branch.name}
                </option>
              ))}
            </select>
            <span class="field__hint">What it adds.</span>
          </label>
        </div>
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="title" required placeholder="Add a feature" />
        </label>
        <div class="field">
          <label class="field__label" for="new-pull-body">
            Description
          </label>
          <MarkdownEditor
            id="new-pull-body"
            name="body"
            rows={8}
            placeholder="What does this change?"
            value={props.template ?? ""}
          />
        </div>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create pull request
          </button>
        </div>
      </form>
    </FormPage>
  );
}

/**
 * One requirement of a pull request, as `/pulls/:number/requirements` states it (0034).
 *
 * `viewerCanApproveAs` is the API's answer to "may this session choose this capacity":
 * the merge box shows every requirement, but only an eligible one can be picked in the
 * "Approving as" selector (0030).
 */
export interface RequirementRow {
  /** `floor` or `rule:<id>`: the value a review carries as its capacity. */
  key: string;
  kind: "floor" | "rule";
  mode?: string;
  label: string;
  path?: string;
  need: number;
  have: number;
  optional: boolean;
  blocking?: boolean;
  satisfied: boolean;
  approvers?: Array<{ kind: "user" | "team"; subject: string }>;
  satisfiedBy?: string[];
  viewerCanApproveAs?: boolean;
}

export function PullFilesPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pull: { number: number; title: string; state: string };
  files: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
  }>;
  /** The API refused the read, which is not the same as a diff with no files in it. */
  refused?: boolean;
  /** The pull's review threads, drawn under the lines they name (0100). */
  threads?: InlineThread[];
  /** Where a writer may start a thread; absent for everybody else. */
  newThread?: { action: string; next: string };
}) {
  const base = `/${props.repo.full_name}`;
  const additions = props.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = props.files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <>
      <PageHeader
        title={`Changed files #${props.pull.number}`}
        description={`${props.pull.title} · ${props.files.length} ${
          props.files.length === 1 ? "file" : "files"
        } changed · +${additions} −${deletions}`}
        actions={
          <a class="btn" href={`${base}/pulls?selected=${props.pull.number}`}>
            Back to pull request
          </a>
        }
      />

      {props.refused ? (
        <Empty>
          This diff cannot be read from {props.repo.full_name}: the head branch is in another
          repository. Fetch both and run <code>git diff</code>.
        </Empty>
      ) : props.files.length === 0 ? (
        <Empty>This pull request changes no files.</Empty>
      ) : (
        props.files.map((file) => {
          const parsed = file.patch ? parseUnifiedDiff(file.patch) : [];
          return (
            <section class="card row-gap-lg">
              <DiffFileView
                status={file.status}
                path={file.filename}
                additions={file.additions}
                deletions={file.deletions}
                lines={parsed[0]?.lines ?? []}
                threads={props.threads}
                {...(props.newThread
                  ? { newThread: { ...props.newThread, path: file.filename } }
                  : {})}
                // The API omits `patch` for binary and oversized files; an empty box would
                // read as "no change" rather than "nothing to show here".
                empty="No text diff: this file is binary, or its patch is too large to show."
              />
            </section>
          );
        })
      )}
    </>
  );
}

export function MergeQueuePage(props: {
  repo: RepoSummary & { full_name: string };
  entries: Array<{
    pull_number: number;
    state: string;
    head_sha: string;
    enqueued_at: string;
    error?: string | null;
    merge_commit_sha?: string | null;
  }>;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title="Merge queue"
        actions={
          <a class="btn" href={`${base}/pulls`}>
            Pull requests
          </a>
        }
      />
      {props.entries.length === 0 ? (
        <Empty>Nothing is queued.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.entries.map((entry) => (
              <li class="list__row">
                <span
                  class={`state ${entry.state === "failed" ? "state--fail" : "state--open"} state__icon`}
                  aria-hidden="true"
                >
                  <Icon name={entry.state === "failed" ? "x" : "clock"} size={20} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={`${base}/pulls?selected=${entry.pull_number}`}>#{entry.pull_number}</a>
                  </div>
                  <div class="list__meta">
                    <span class={`pill ${entry.state === "failed" ? "pill--fail" : "pill--open"}`}>
                      {entry.state}
                    </span>
                    <RelativeTime value={entry.enqueued_at} />
                    {entry.error ? <span>{entry.error}</span> : null}
                    {entry.merge_commit_sha ? (
                      <span>merged as {entry.merge_commit_sha.slice(0, 7)}</span>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
