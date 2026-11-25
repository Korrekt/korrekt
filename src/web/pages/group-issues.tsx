import { Icon } from "../icons";
import { LabelChip } from "./labels";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { RelativeTime } from "./time";

export interface GroupIssueRow {
  repo: string;
  number: number;
  title: string;
  state: string;
  labels: Array<{ name: string; color: string }>;
  user?: { login: string } | null;
  assignees: Array<{ login: string }>;
  milestone?: { title: string } | null;
  comments: number;
  updated_at: string;
}

/**
 * One board across a whole group (D36's group, GitHub's "organisation issues").
 *
 * The rows come from each repository's own issue list rather than a second index: there is
 * still exactly one projection (D7), and the repository column is the only thing this view
 * adds. Filters are in the query string, so a filtered board is a link someone can paste.
 */
export function GroupIssuesPage(props: {
  group: { login: string; name: string };
  repos: string[];
  issues: GroupIssueRow[];
  state: string;
  filters: { repo?: string; assignee?: string; label?: string };
  canWrite: boolean;
  viewer: string | null;
}) {
  const base = `/groups/${props.group.login}`;
  const query = new URLSearchParams();
  if (props.state !== "open") query.set("state", props.state);
  if (props.filters.repo) query.set("repo", props.filters.repo);
  if (props.filters.assignee) query.set("assignee", props.filters.assignee);
  if (props.filters.label) query.set("label", props.filters.label);
  const qs = query.toString();
  const stateHref = (state: string) => {
    const next = new URLSearchParams(query);
    if (state === "open") next.delete("state");
    else next.set("state", state);
    const search = next.toString();
    return `${base}/issues${search ? `?${search}` : ""}`;
  };

  return (
    <>
      <PageHeader
        title={`${props.group.name || props.group.login} issues`}
        description={`Everything ${props.state === "open" ? "open" : props.state} across ${props.repos.length} ${props.repos.length === 1 ? "repository" : "repositories"}.`}
        actions={
          <a class="btn" href={base}>
            Group overview
          </a>
        }
      />

      <section class="card">
        <div class="card__body">
          <form class="form" method="get" action={`${base}/issues`}>
            <input type="hidden" name="state" value={props.state} />
            <div class="field-row">
              <label class="field">
                <span class="field__label">Repository</span>
                <select class="select" name="repo">
                  <option value="">any repository</option>
                  {props.repos.map((repo) => (
                    <option value={repo} selected={props.filters.repo === repo}>
                      {repo}
                    </option>
                  ))}
                </select>
              </label>
              <label class="field">
                <span class="field__label">Assignee</span>
                <input
                  class="input"
                  name="assignee"
                  value={props.filters.assignee ?? ""}
                  placeholder="anyone"
                />
              </label>
              <label class="field">
                <span class="field__label">Label</span>
                <input
                  class="input"
                  name="label"
                  value={props.filters.label ?? ""}
                  placeholder="any label"
                />
              </label>
            </div>
            <div class="form__actions">
              <button class="btn" type="submit">
                Apply
              </button>
              <a class="btn" href={`${base}/issues`}>
                Clear
              </a>
            </div>
          </form>
        </div>
      </section>

      <div class="cluster">
        <div class="seg" role="group" aria-label="Filter by state">
          <a href={stateHref("open")} aria-current={props.state === "open" ? "true" : undefined}>
            Open
          </a>
          <a
            href={stateHref("closed")}
            aria-current={props.state === "closed" ? "true" : undefined}
          >
            Closed
          </a>
        </div>
      </div>

      {props.issues.length === 0 ? (
        <Empty>
          <p>No issues match this view.</p>
          <p class="muted">
            {props.state === "open"
              ? "Nothing open in this group's repositories."
              : "Try the open tab."}
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="visually-hidden">
                  {props.state} issues across {props.group.name || props.group.login}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <span class="visually-hidden">State</span>
                    </th>
                    <th scope="col">Issue</th>
                    <th scope="col" class="col-repo">
                      Repository
                    </th>
                    <th scope="col" class="col-assignee">
                      Assignee
                    </th>
                    <th scope="col" class="col-comments">
                      Comments
                    </th>
                    <th scope="col" class="col-updated">
                      Updated
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {props.issues.map((issue) => (
                    <tr>
                      <td class="col-state">
                        <span
                          class={`state ${issue.state === "open" ? "state--open" : "state--shut"}`}
                        >
                          <span aria-hidden="true">
                            <Icon name={issue.state === "open" ? "open" : "shut"} size={18} />
                          </span>
                          <span class="visually-hidden">{issue.state}</span>
                        </span>
                      </td>
                      <td class="col-issue">
                        <a
                          class="list__title"
                          href={`/${issue.repo}/issues?selected=${issue.number}`}
                        >
                          {issue.title}
                        </a>
                        <span class="num muted">#{issue.number}</span>
                        <div class="issue-labels">
                          {issue.labels.map((label) => (
                            <LabelChip name={label.name} color={label.color} />
                          ))}
                        </div>
                        <div class="board-mobile-meta muted">
                          {issue.repo} · {issue.user?.login ?? "unknown"} · {issue.comments}{" "}
                          comments
                        </div>
                      </td>
                      <td class="col-repo">
                        <a href={`/${issue.repo}`}>
                          {issue.repo.replace(`${props.group.login}/`, "")}
                        </a>
                      </td>
                      <td class="col-assignee">
                        {issue.assignees.length === 0 ? (
                          <span class="muted">—</span>
                        ) : (
                          issue.assignees.map((assignee) => assignee.login).join(", ")
                        )}
                      </td>
                      <td class="col-comments">{issue.comments}</td>
                      <td class="col-updated">
                        <RelativeTime value={issue.updated_at} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
