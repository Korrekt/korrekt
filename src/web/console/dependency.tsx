import { Icon } from "../icons";
import { RelationRef } from "./relation-ref";

/** An issue this one waits on, or one that waits on it (0082, 0110). */
export interface DependencyRow {
  number: number;
  /** `owner/name`; for a row at home it is this issue's own repository. */
  repository: string;
  repository_url: string;
  title: string;
  state: string;
  html_url: string;
}

/**
 * The dependency facts, drawn as one row each — what this record waits for and what waits
 * for it. The add and remove controls sit beside the list they change, and both directions
 * read the same rows, so removing here changes the other record's page too.
 *
 * Either end may name another repository (0110). The far end is drawn as `owner/name#12`
 * and its remove form names the repository in the query, which is the shape the route
 * already answers; a row in a repository the reader cannot read is not in the payload at
 * all, so there is never a placeholder to draw.
 */
export function DependencyFacts(props: {
  base: string;
  /** This issue's repository key, for the rows that live at home. */
  repo: string;
  number: number;
  blockedBy: DependencyRow[];
  blocking: DependencyRow[];
  next: string;
  canWrite?: boolean;
}) {
  const row = (issue: DependencyRow, action?: string) => (
    <div class="cluster" style="gap: var(--s2); min-width: 0">
      <RelationRef
        base={props.base}
        repo={props.repo}
        repository={issue.repository}
        number={issue.number}
      />
      <span class="muted">{issue.title}</span>
      {issue.state !== "open" ? <span class="pill">closed</span> : null}
      {action ? (
        <form method="post" action={action} style="margin-left: auto">
          <input type="hidden" name="return_to" value={props.next} />
          <button class="btn btn--sm btn--quiet" type="submit">
            Remove
          </button>
        </form>
      ) : null}
    </div>
  );

  // A blocker at home is named by its number; one in another repository carries that
  // repository in the query, because the route's path has no room for it (0110).
  const removeHref = (issue: DependencyRow) =>
    issue.repository === props.repo
      ? `${props.base}/issues/${props.number}/dependencies/${issue.number}/remove`
      : `${props.base}/issues/${props.number}/dependencies/${issue.number}/remove?repo=${encodeURIComponent(issue.repository)}`;

  return (
    <>
      <div class="con__fact">
        <dt>Blocked by</dt>
        <dd class="cluster" style="gap: var(--s2); align-items: start">
          <div class="stack stack--tight" style="flex: 1; min-width: 0">
            {props.blockedBy.length === 0 ? (
              <span class="muted">nothing</span>
            ) : (
              props.blockedBy.map((issue) =>
                row(issue, props.canWrite ? removeHref(issue) : undefined),
              )
            )}
          </div>
          {/* The form is one button until it is wanted: a row of facts is read, not
              filled in, and an always-open field costs a line of every read. */}
          {props.canWrite ? (
            <details class="facts-picker">
              <summary aria-label="Add a blocking issue" title="Add a blocking issue">
                <Icon name="plus" size={14} />
              </summary>
              <form
                method="post"
                action={`${props.base}/issues/${props.number}/dependencies`}
                class="facts-panel"
              >
                <input type="hidden" name="return_to" value={props.next} />
                <div class="facts-panel__list">
                  <label class="field">
                    <span class="field__label">Issue</span>
                    <input
                      class="input"
                      name="number"
                      required
                      placeholder="#"
                      aria-label="Issue this one waits for"
                    />
                    {/* A number alone names this repository; a blocker elsewhere is
                        written the way a person writes it (0110). */}
                    <span class="field__hint">12, or owner/name#12 in another repository</span>
                  </label>
                </div>
                <div class="facts-panel__actions">
                  <button class="btn btn--sm btn--primary" type="submit">
                    Add
                  </button>
                </div>
              </form>
            </details>
          ) : null}
        </dd>
      </div>
      {props.blocking.length > 0 ? (
        <div class="con__fact">
          <dt>Blocking</dt>
          <dd class="stack stack--tight">{props.blocking.map((issue) => row(issue))}</dd>
        </div>
      ) : null}
    </>
  );
}
