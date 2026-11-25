import { Icon } from "../icons";
import { Empty } from "./markdown";
import { PageHeader, StatusMessage } from "./page-layout";
import { Duration, RelativeTime } from "./time";
import type { RepoSummary } from "./visibility";

export interface RunSummary {
  number: number;
  sha: string;
  ref: string;
  event: string;
  status: string;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  created_by: string;
  job_count: number;
  jobs?: Array<{
    id: string;
    name: string;
    status: string;
    conclusion: string | null;
    attempts: number;
    runner: string | null;
    error: string | null;
    started_at: string | null;
    completed_at: string | null;
    image?: string;
    steps?: Array<{ run: string; name?: string }>;
  }>;
}

/** Runs for one repository (D39). The trigger is manual in this version; push is next. */
export function RunsPage(props: {
  repo: RepoSummary & { full_name: string };
  runs: RunSummary[];
  viewer: string | null;
  canWrite: boolean;
  flash?: string;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title="Runs"
        description="Pipelines from .korrekt/ci.yml at the commit being tested."
        actions={
          props.canWrite ? (
            <form method="post" action={`${base}/runs`}>
              <button class="btn btn--primary" type="submit">
                Run pipeline
              </button>
            </form>
          ) : null
        }
      />
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}

      {props.runs.length === 0 ? (
        <Empty>
          <p>No runs yet.</p>
          <p class="muted">
            Add <code>.korrekt/ci.yml</code> to the repository, then run the pipeline.
          </p>
        </Empty>
      ) : (
        <section class="card">
          <div class="card__body card__body--tight">
            <div class="table-scroll">
              <table class="table">
                <caption class="visually-hidden">Runs, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col">
                      <span class="visually-hidden">Status</span>
                    </th>
                    <th scope="col">Run</th>
                    <th scope="col" class="col-repo">
                      Commit
                    </th>
                    <th scope="col" class="col-assignee">
                      Event
                    </th>
                    <th scope="col" class="col-updated">
                      Started
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {props.runs.map((run) => (
                    <tr>
                      <td class="col-state">
                        <span
                          class={`state ${
                            run.status === "success"
                              ? "state--open"
                              : run.status === "failure"
                                ? "state--fail"
                                : "state--shut"
                          }`}
                          aria-hidden="true"
                        >
                          <Icon
                            name={
                              run.status === "success"
                                ? "check"
                                : run.status === "failure"
                                  ? "x"
                                  : "clock"
                            }
                            size={18}
                          />
                        </span>
                        <span class="visually-hidden">{run.status}</span>
                      </td>
                      <td>
                        <a class="list__title" href={`${base}/runs/${run.number}`}>
                          #{run.number}
                        </a>
                        <div class="muted">
                          {run.job_count} {run.job_count === 1 ? "job" : "jobs"} ·{" "}
                          <Duration from={run.started_at} to={run.completed_at} />
                        </div>
                      </td>
                      <td class="col-repo">
                        <code>{run.sha.slice(0, 7)}</code> {run.ref.replace("refs/heads/", "")}
                      </td>
                      <td class="col-assignee">{run.event}</td>
                      <td class="col-updated">
                        <RelativeTime value={run.started_at ?? run.created_at} />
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
