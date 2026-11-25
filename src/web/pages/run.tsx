import { Icon } from "../icons";
import { PageHeader } from "./page-layout";
import { Duration } from "./time";
import type { RunSummary } from "./runs";
import type { RepoSummary } from "./visibility";

/** One run: its jobs, their steps and the tail of the log. */
export function RunPage(props: {
  repo: RepoSummary & { full_name: string };
  run: RunSummary;
  log: string;
  accent: string;
  artifacts?: Array<{ name: string; size: number; href: string; expired: boolean }>;
  viewer: string | null;
}) {
  const base = `/${props.repo.full_name}`;
  return (
    <>
      <PageHeader
        title={`Run #${props.run.number} · ${props.run.status}`}
        description={`${props.run.sha.slice(0, 7)} on ${props.run.ref.replace("refs/heads/", "")} · ${props.run.event}`}
        actions={
          <>
            {/*
              A run that cannot finish pins the check a merge waits on, so stopping it is
              the way out (D41). Two things are deliberate here: it is a plain form, like
              every other action in this UI — no fetch, nothing to break when JS is off —
              and it posts to the endpoint `gh run cancel` uses, because the page is a
              client of the API (D19) and the API already answers a form post with a
              redirect back here.
            */}
            {props.viewer && (props.run.status === "queued" || props.run.status === "running") ? (
              <form
                method="post"
                action={`/api/v3/repos/${props.repo.full_name}/actions/runs/${props.run.number}/cancel`}
              >
                <button class="btn" type="submit">
                  Cancel run
                </button>
              </form>
            ) : null}
            <a class="btn" href={`${base}/runs`}>
              All runs
            </a>
          </>
        }
      />

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Jobs</h2>
          <div class="cluster">
            <span class="muted small">
              {(props.run.jobs ?? []).length} {(props.run.jobs ?? []).length === 1 ? "job" : "jobs"}
            </span>
          </div>
        </div>
        {props.run.jobs && props.run.jobs.length > 0 ? (
          <ul class="list">
            {props.run.jobs.map((job) => {
              const outcome = job.conclusion ?? job.status;
              return (
                <li class="list__row">
                  <span
                    class={`state ${
                      outcome === "success"
                        ? "state--open"
                        : outcome === "failure"
                          ? "state--fail"
                          : "state--shut"
                    } state__icon`}
                    aria-hidden="true"
                  >
                    <Icon
                      name={outcome === "success" ? "check" : outcome === "failure" ? "x" : "clock"}
                      size={20}
                    />
                  </span>
                  <div class="list__main">
                    <div class="list__title">
                      {job.name}
                      <span class="visually-hidden">{outcome}</span>
                    </div>
                    <div class="list__meta">
                      <span>{outcome}</span>
                      <Duration from={job.started_at} to={job.completed_at} />
                      {job.image ? <code>{job.image}</code> : null}
                      {job.runner ? <span>runner {job.runner}</span> : null}
                      {job.attempts > 1 ? <span>attempt {job.attempts}</span> : null}
                    </div>
                    {job.error ? <p class="notice">{job.error}</p> : null}
                    {job.steps && job.steps.length > 0 ? (
                      <ol class="run-steps">
                        {job.steps.map((step) => (
                          <li>
                            {step.name ? <span class="step-name">{step.name}</span> : null}
                            <code>{step.run}</code>
                          </li>
                        ))}
                      </ol>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div class="card__body">
            <p class="muted">No jobs recorded.</p>
          </div>
        )}
      </section>

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Artifacts</h2>
        </div>
        {props.artifacts && props.artifacts.length > 0 ? (
          <ul class="list">
            {props.artifacts.map((artifact) => (
              <li class="list__row">
                <span class="list__icon">
                  <Icon name="file" size={19} />
                </span>
                <div class="list__main">
                  <div class="list__title">
                    <a href={artifact.href}>{artifact.name}</a>
                  </div>
                  <div class="list__meta">
                    {(artifact.size / 1024).toFixed(1)} KiB
                    {artifact.expired ? " · expired" : ""}
                  </div>
                </div>
                <div class="list__end">
                  {artifact.expired ? null : props.viewer ? (
                    <a class="btn btn--sm" href={artifact.href}>
                      Download
                    </a>
                  ) : (
                    // Artifact downloads need a credential, as they do on GitHub.
                    <a class="btn btn--sm" href="/login">
                      Sign in to download
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div class="card__body">
            <p class="muted">
              Nothing was uploaded. A job uploads what its <code>artifacts:</code> key names.
            </p>
          </div>
        )}
      </section>

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Log</h2>
        </div>
        {props.log ? (
          <div class="card__body card__body--tight">
            <pre class="run-log" tabIndex={0} aria-label={`Log for run ${props.run.number}`}>
              {props.log}
            </pre>
          </div>
        ) : (
          <div class="card__body">
            <p class="muted">
              Nothing yet. A leased job writes its log here in chunks; the worker that holds it is{" "}
              {props.accent}.
            </p>
          </div>
        )}
      </section>
    </>
  );
}
