import { IssueNav } from "./issues";
import { LabelChip, sortLabels } from "./labels";
import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { RelativeTime } from "./time";
import type { RepoSummary } from "./visibility";

export function LabelsPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  labels: Array<{ name: string; color: string; description?: string | null }>;
  canWrite: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const labels = sortLabels(props.labels);

  return (
    <>
      <IssueNav base={base} active="labels" />
      <PageHeader
        title="Labels"
        description="Labels are how a repository names its work. They appear on issues and pull requests."
      />
      {props.canWrite ? (
        <details class="panel">
          <summary class="btn">New label</summary>
          <form method="post" action={`${base}/labels`} class="form">
            <label class="field">
              <span class="field__label">Name</span>
              <input class="input" name="name" required placeholder="needs-triage" />
            </label>
            <label class="field">
              <span class="field__label">Colour</span>
              <input
                class="input mono"
                name="color"
                placeholder="d73a4a"
                pattern="#?[0-9a-fA-F]{6}"
              />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <input class="input" name="description" placeholder="What this label means" />
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Create label
              </button>
            </div>
          </form>
        </details>
      ) : null}
      {labels.length === 0 ? (
        <Empty>No labels yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {labels.map((label) => (
              <li class="list__row">
                <LabelChip name={label.name} color={label.color} />
                <div class="list__main">
                  {label.description ? <div class="list__meta">{label.description}</div> : null}
                </div>
                {props.canWrite ? (
                  <div class="list__end">
                    <details class="inline-panel">
                      <summary class="btn btn--sm">Edit</summary>
                      <form method="post" action={`${base}/labels/update`} class="form">
                        <input type="hidden" name="original" value={label.name} />
                        <label class="field">
                          <span class="field__label">Name</span>
                          <input class="input" name="name" value={label.name} required />
                        </label>
                        <label class="field">
                          <span class="field__label">Colour</span>
                          <input
                            class="input mono"
                            name="color"
                            value={label.color}
                            pattern="#?[0-9a-fA-F]{6}"
                          />
                        </label>
                        <label class="field">
                          <span class="field__label">Description</span>
                          <input class="input" name="description" value={label.description ?? ""} />
                        </label>
                        <div class="form__actions">
                          <button class="btn btn--primary" type="submit">
                            Save label
                          </button>
                        </div>
                      </form>
                    </details>
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`${base}/labels/delete?name=${encodeURIComponent(label.name)}`}
                    >
                      Delete {label.name}…
                    </a>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export interface MilestoneSummary {
  number: number;
  title: string;
  description?: string | null;
  state: string;
  due_on?: string | null;
  open_issues: number;
  closed_issues: number;
}

export function MilestonesPage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  milestones: MilestoneSummary[];
  state: string;
  canWrite: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const tab = (state: string, label: string) => (
    <a
      href={`${base}/milestones?state=${state}`}
      aria-current={props.state === state ? "true" : undefined}
    >
      {label}
    </a>
  );

  return (
    <>
      <IssueNav base={base} active="milestones" />
      <PageHeader
        title="Milestones"
        description="A milestone groups issues towards a date or a release."
      />
      <div class="cluster">
        <div class="seg" role="group" aria-label="Filter by state">
          {tab("open", "Open")}
          {tab("closed", "Closed")}
        </div>
      </div>
      {props.canWrite ? (
        <details class="panel">
          <summary class="btn">New milestone</summary>
          <form method="post" action={`${base}/milestones`} class="form">
            <label class="field">
              <span class="field__label">Title</span>
              <input class="input" name="title" required placeholder="v1.0" />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea
                class="input"
                name="description"
                rows={3}
                placeholder="What ships in this one?"
              />
            </label>
            <label class="field">
              <span class="field__label">Due date</span>
              <input class="input" name="due_on" type="date" />
            </label>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Create milestone
              </button>
            </div>
          </form>
        </details>
      ) : null}
      {props.milestones.length === 0 ? (
        <Empty>No {props.state} milestones.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.milestones.map((milestone) => {
              const total = milestone.open_issues + milestone.closed_issues;
              const percent = total === 0 ? 0 : Math.round((milestone.closed_issues / total) * 100);
              return (
                <li class="list__row">
                  <div class="list__main">
                    <div class="list__title">
                      <a href={`${base}/issues?milestone=${milestone.number}`}>{milestone.title}</a>
                    </div>
                    {milestone.description ? (
                      <div class="list__meta">{milestone.description}</div>
                    ) : null}
                    <div class="list__meta">
                      <span>
                        {milestone.due_on ? (
                          <>
                            Due <RelativeTime value={milestone.due_on} />
                          </>
                        ) : (
                          "No due date"
                        )}
                      </span>
                      <span>{percent}% complete</span>
                      <span>
                        {milestone.open_issues} open, {milestone.closed_issues} closed
                      </span>
                    </div>
                    <div
                      class="bar"
                      role="progressbar"
                      aria-valuenow={percent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <span style={`width: ${percent}%`} />
                    </div>
                  </div>
                  <div class="list__end">
                    <span
                      class={milestone.state === "open" ? "pill pill--open" : "pill pill--shut"}
                    >
                      {milestone.state}
                    </span>
                    {props.canWrite ? (
                      <form
                        method="post"
                        action={`${base}/milestones/${milestone.number}/${milestone.state === "open" ? "close" : "reopen"}`}
                      >
                        <button class="btn" type="submit">
                          {milestone.state === "open" ? "Close milestone" : "Reopen milestone"}
                        </button>
                      </form>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
