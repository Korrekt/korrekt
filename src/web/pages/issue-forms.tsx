import { PRIORITIES } from "../../store/types";
import { MarkdownEditor } from "../markdown-editor";
import { StatusField, type IssueSummary } from "./issues";
import { AUTOSUBMIT_SELECT_SCRIPT } from "../page-scripts";
import { FormPage } from "./page-layout";
import type { RepoSummary } from "./visibility";

/**
 * The two issue forms, and the schedule fields Korrekt adds to them (0094): a priority, a
 * start and a due date, and the parent that makes the issue a subtask (0093).
 *
 * The status is here because it is a field on the issue (0114), not a column of a board:
 * the board's drag writes exactly this field, and an empty choice is `Untriaged`.
 */

export function IssueEditPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issue: IssueSummary & {
    body: string;
    assignees: Array<{ login: string }>;
    milestone?: { number?: number; title: string } | null;
  };
  milestones: Array<{ number: number; title: string }>;
}) {
  const base = `/${props.repo.full_name}`;

  return (
    <FormPage
      title={`Edit issue #${props.issue.number}`}
      description={`Opened in ${props.repo.full_name}. Changing the state here is the same write as closing it from the issue.`}
    >
      <form method="post" action={`${base}/issues/${props.issue.number}/edit`} class="form">
        <label class="field">
          <span class="field__label">Title</span>
          <input class="input" name="title" value={props.issue.title} required />
        </label>
        <div class="field">
          <label class="field__label" for="issue-edit-body">
            Description
          </label>
          <MarkdownEditor id="issue-edit-body" name="body" rows={10} value={props.issue.body} />
        </div>
        <div class="field-row">
          <label class="field">
            <span class="field__label">Labels</span>
            <input
              class="input"
              name="labels"
              value={props.issue.labels.map((label) => label.name).join(", ")}
              placeholder="bug, ui"
            />
          </label>
          <label class="field">
            <span class="field__label">Assignees</span>
            <input
              class="input"
              name="assignees"
              value={props.issue.assignees.map((assignee) => assignee.login).join(", ")}
              placeholder="octocat"
            />
          </label>
        </div>
        <div class="field-row">
          <label class="field">
            <span class="field__label">Milestone</span>
            <select class="select" name="milestone">
              <option value="" selected={!props.issue.milestone}>
                No milestone
              </option>
              {props.milestones.map((milestone) => (
                <option
                  value={String(milestone.number)}
                  selected={props.issue.milestone?.title === milestone.title}
                >
                  {milestone.title}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            <span class="field__label">State</span>
            <select class="select" name="state">
              <option value="open" selected={props.issue.state === "open"}>
                Open
              </option>
              <option value="closed" selected={props.issue.state === "closed"}>
                Closed
              </option>
            </select>
          </label>
        </div>
        {/* Korrekt's own fields (0094): four words and two days, each cleared by leaving it
            empty rather than by a stored "none". */}
        <div class="field-row">
          <label class="field">
            <span class="field__label">Priority</span>
            <select class="select" name="priority">
              <option value="">No priority</option>
              {PRIORITIES.map((word) => (
                <option value={word} selected={props.issue.priority === word}>
                  {word}
                </option>
              ))}
            </select>
          </label>
          <label class="field">
            <span class="field__label">Parent issue</span>
            <input
              class="input"
              name="parent"
              placeholder="#"
              value={
                props.issue.parent ? String(props.issue.parent) : (props.issue.parent_ref ?? "")
              }
            />
            {/* A number alone names this repository; a parent elsewhere is written the
                way a person writes it (0110). */}
            <span class="field__hint">12, or owner/name#12 in another repository</span>
          </label>
        </div>
        <StatusField value={props.issue.status} />
        <div class="field-row">
          <label class="field">
            <span class="field__label">Start date</span>
            <input class="input" type="date" name="start_on" value={props.issue.start_on ?? ""} />
          </label>
          <label class="field">
            <span class="field__label">Due date</span>
            <input class="input" type="date" name="due_on" value={props.issue.due_on ?? ""} />
          </label>
        </div>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Save changes
          </button>
          <a class="btn btn--quiet" href={`${base}/issues?selected=${props.issue.number}`}>
            Cancel
          </a>
        </div>
      </form>
    </FormPage>
  );
}

export function NewIssuePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  milestones?: Array<{ number: number; title: string }>;
  /** `.github/ISSUE_TEMPLATE`, when the repository has any (0083). */
  templates?: Array<{ file: string; name: string; about: string }>;
  /** The chosen template's body and defaults, already applied. */
  chosen?: { file: string; title?: string; labels?: string; body: string };
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <FormPage
      title="New issue"
      description={`Opened in ${props.repo.full_name}. Anyone who can read the repository can read it.`}
    >
      {props.templates && props.templates.length > 0 ? (
        // A GET, not a form post: choosing a template reloads the page with its body, so
        // the picker costs no write and the back button still works.
        <form method="get" action={`${base}/issues/new`} class="form">
          <label class="field">
            <span class="field__label">Template</span>
            <select class="select" name="template" data-autosubmit>
              <option value="">No template</option>
              {props.templates.map((template) => (
                <option value={template.file} selected={template.file === props.chosen?.file}>
                  {template.name}
                </option>
              ))}
            </select>
            {props.chosen ? (
              <span class="field__hint">
                {props.templates.find((template) => template.file === props.chosen?.file)?.about ??
                  ""}
              </span>
            ) : null}
          </label>
          <noscript>
            <div class="form__actions">
              <button class="btn btn--sm" type="submit">
                Use template
              </button>
            </div>
          </noscript>
        </form>
      ) : null}
      <form method="post" action={`${base}/issues`} class="form">
        <label class="field">
          <span class="field__label">Title</span>
          <input
            class="input"
            name="title"
            required
            placeholder="Something is wrong"
            value={props.chosen?.title ?? ""}
          />
        </label>
        <div class="field">
          <label class="field__label" for="new-issue-body">
            Description
          </label>
          <MarkdownEditor
            id="new-issue-body"
            name="body"
            rows={10}
            placeholder="What happened?"
            value={props.chosen?.body ?? ""}
          />
        </div>
        <div class="field-row">
          <label class="field">
            <span class="field__label">Labels</span>
            <input
              class="input"
              name="labels"
              placeholder="bug, ui"
              value={props.chosen?.labels ?? ""}
            />
          </label>
          <label class="field">
            <span class="field__label">Assignees</span>
            <input class="input" name="assignees" placeholder="octocat" />
          </label>
        </div>
        {props.milestones && props.milestones.length > 0 ? (
          <label class="field">
            <span class="field__label">Milestone</span>
            <select class="select select--narrow" name="milestone">
              <option value="">No milestone</option>
              {props.milestones.map((milestone) => (
                <option value={String(milestone.number)}>{milestone.title}</option>
              ))}
            </select>
          </label>
        ) : null}
        <div class="field-row">
          <label class="field">
            <span class="field__label">Priority</span>
            <select class="select" name="priority">
              <option value="">No priority</option>
              {PRIORITIES.map((word) => (
                <option value={word}>{word}</option>
              ))}
            </select>
          </label>
          <label class="field">
            <span class="field__label">Parent issue</span>
            <input class="input" name="parent" placeholder="#" />
            {/* A number alone names this repository; a parent elsewhere is written the
                way a person writes it (0110). */}
            <span class="field__hint">12, or owner/name#12 in another repository</span>
          </label>
        </div>
        <StatusField />
        <div class="field-row">
          <label class="field">
            <span class="field__label">Start date</span>
            <input class="input" type="date" name="start_on" />
          </label>
          <label class="field">
            <span class="field__label">Due date</span>
            <input class="input" type="date" name="due_on" />
          </label>
        </div>
        <div class="form__actions">
          <button class="btn btn--primary" type="submit">
            Create issue
          </button>
        </div>
      </form>
      {props.templates && props.templates.length > 0 ? (
        <script dangerouslySetInnerHTML={{ __html: AUTOSUBMIT_SELECT_SCRIPT }} />
      ) : null}
    </FormPage>
  );
}
