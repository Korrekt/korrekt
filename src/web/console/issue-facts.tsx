import { Icon } from "../icons";
import { Avatar, LabelChip, sortLabels, type IssueSummary, type RepoSummary } from "../pages";
import type { PaneFailure } from "../panes";
import { DependencyFacts, type DependencyRow } from "./dependency";
import { IssueScheduleFacts } from "./issue-schedule";
import { LinkedFact, type LinkedRecord } from "./linked";

/** The record's facts: each row carries the value and the picker that edits it. */
export function IssueFacts(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  base: string;
  href: string;
  canWrite?: boolean;
  labels?: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  selected: IssueSummary & { body?: string; created_at?: string };
  dependencies?: { blocked_by: DependencyRow[]; blocking: DependencyRow[] };
  links?: LinkedRecord[];
  linksFailure?: PaneFailure;
}) {
  const base = props.base;
  const selected = props.selected;
  const repoLabels = sortLabels(props.labels ?? []);
  return (
    <>
      {/* The facts rail's pickers, at the rail's own rhythm: the summary sits beside
      the value it edits, and the checked boxes submit the complete set. */}
      <dl class="con__facts">
        <div class="con__fact">
          <dt>Labels</dt>
          <dd class="cluster" style="gap: var(--s2)">
            {selected.labels.length === 0 ? <span class="muted">none</span> : null}
            {selected.labels.map((label) => (
              <LabelChip name={label.name} color={label.color} />
            ))}
            {props.canWrite && repoLabels.length > 0 ? (
              <details class="facts-picker">
                <summary aria-label="Edit labels" title="Edit labels">
                  <Icon name="gear" size={14} />
                </summary>
                <form
                  class="facts-panel"
                  method="post"
                  action={`${base}/issues/${selected.number}/labels`}
                >
                  <input type="hidden" name="return_to" value={props.href} />
                  <div class="facts-panel__list">
                    {repoLabels.map((label) => (
                      <label class="check-row">
                        <input
                          type="checkbox"
                          name="labels"
                          value={label.name}
                          checked={selected.labels.some((current) => current.name === label.name)}
                        />
                        <LabelChip name={label.name} color={label.color} />
                      </label>
                    ))}
                  </div>
                  <div class="facts-panel__actions">
                    <button class="btn btn--sm btn--primary" type="submit">
                      Apply
                    </button>
                  </div>
                </form>
              </details>
            ) : null}
          </dd>
        </div>
        <div class="con__fact">
          <dt>Assignees</dt>
          <dd class="cluster" style="gap: var(--s2)">
            {(selected.assignees ?? []).length === 0 ? <span class="muted">unassigned</span> : null}
            {(selected.assignees ?? []).map((assignee) => (
              <span class="person">
                <Avatar login={assignee.login} size={16} />
                {assignee.login}
              </span>
            ))}
            {props.canWrite && (props.assignees ?? []).length > 0 ? (
              <details class="facts-picker">
                <summary aria-label="Edit assignees" title="Edit assignees">
                  <Icon name="gear" size={14} />
                </summary>
                <form
                  class="facts-panel"
                  method="post"
                  action={`${base}/issues/${selected.number}/assignees`}
                >
                  <input type="hidden" name="return_to" value={props.href} />
                  <div class="facts-panel__list">
                    {(props.assignees ?? []).map((user) => (
                      <label class="check-row">
                        <input
                          type="checkbox"
                          name="assignees"
                          value={user.login}
                          checked={(selected.assignees ?? []).some(
                            (current) => current.login === user.login,
                          )}
                        />
                        <Avatar login={user.login} size={20} />
                        {user.login}
                      </label>
                    ))}
                  </div>
                  <div class="facts-panel__actions">
                    <button class="btn btn--sm btn--primary" type="submit">
                      Apply
                    </button>
                  </div>
                </form>
              </details>
            ) : null}
          </dd>
        </div>
        <div class="con__fact">
          <dt>Milestone</dt>
          <dd>{selected.milestone?.title ?? "none"}</dd>
        </div>
        {/* Priority, the two dates, the parent and the subtasks (0094, 0093). They travel
            on the record itself, so a pane that has the issue has them. */}
        <IssueScheduleFacts
          base={base}
          repo={props.repo.full_name}
          number={selected.number}
          next={props.href}
          canWrite={props.canWrite}
          priority={selected.priority}
          startOn={selected.start_on}
          dueOn={selected.due_on}
          parent={selected.parent}
          parentRef={selected.parent_ref}
          subtasks={selected.subtasks}
        />
        {props.dependencies ? (
          <DependencyFacts
            base={base}
            repo={props.repo.full_name}
            number={selected.number}
            blockedBy={props.dependencies.blocked_by}
            blocking={props.dependencies.blocking}
            next={props.href}
            canWrite={props.canWrite}
          />
        ) : null}
        <LinkedFact
          repo={props.repo.full_name}
          base={base}
          links={props.links}
          failure={props.linksFailure}
        />
      </dl>
    </>
  );
}
