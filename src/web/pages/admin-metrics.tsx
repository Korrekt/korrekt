import {
  DATA_DIR_WARNING,
  RECORDS_WARNING,
  grouped,
  registryDrift,
  sizeLabel,
  stampValue,
  uptimeLabel,
} from "./admin-helpers";
import type { AdminOverview } from "./admin-types";
import { SettingsCard } from "./page-layout";
import { RelativeTime } from "./time";

/** The operator console's readings: uptime, storage, the substrate and the queue. */
export function AdminMetrics(props: {
  overview: AdminOverview;
  maintenance?: {
    runs: number;
    jobs: number;
    artifacts: number;
    notifications: number;
    requeued: number;
    failed: number;
  };
}) {
  const overview = props.overview;
  const counts = overview.counts;
  const queue = overview.queue;
  // `owner/name#number` is the only thing the queue reports about the waiting run, so
  // the link is built from it rather than guessed from an id.
  const [, runRepo, runNumber] =
    (queue.oldest_queued_run ? /^(.+)#(\d+)$/.exec(queue.oldest_queued_run) : null) ?? [];
  const queuedRunHref = runRepo && runNumber ? `/${runRepo}/runs/${runNumber}` : undefined;
  const queuedRunLabel =
    runRepo && runNumber ? `${runRepo} #${runNumber}` : queue.oldest_queued_run;

  const drift = registryDrift(overview);

  return (
    <>
      <SettingsCard title="Overview">
        <div class="stats">
          <div class="stat">
            <div class="stat__n">{uptimeLabel(overview.application.uptime_seconds)}</div>
            {/* The version here is the GHES version this deployment presents, not the
              runtime: the line below already names Bun and its pid. */}
            <div class="stat__k">up · GitHub Enterprise {overview.version}</div>
          </div>
          <div class="stat">
            <div class="stat__n">{overview.store.corruption ? "yes" : "none"}</div>
            <div class="stat__k">store corruption</div>
          </div>
          <div class="stat">
            <div class="stat__n">{overview.registry.ready ? "yes" : "no"}</div>
            <div class="stat__k">registry ready</div>
          </div>
          <div class="stat">
            <div class="stat__n">{overview.enroute.reachable ? "yes" : "no"}</div>
            <div class="stat__k">
              Enroute reachable
              {overview.enroute.reachable && overview.enroute.latency_ms !== null
                ? ` · ${overview.enroute.latency_ms} ms`
                : ""}
            </div>
          </div>
          <div class="stat">
            <div class="stat__n">{grouped(counts.repositories)}</div>
            <div class="stat__k">
              repositories · {grouped(overview.registry.repositories)} in the registry
            </div>
          </div>
          <div class="stat">
            <div class="stat__n">{grouped(queue.queued)}</div>
            <div class="stat__k">
              queued · {grouped(queue.running)} running · {grouped(queue.stalled)} stalled
            </div>
          </div>
        </div>

        <p class="muted">
          Started <RelativeTime value={stampValue(overview.application.started_at)} /> · Bun{" "}
          {overview.application.bun} · pid {overview.application.pid}
        </p>

        {drift.length > 0 ? (
          drift.map((line) => <p class="console-warning">{line}</p>)
        ) : (
          <p class="muted">
            The store and the registry agree on the repository list ({grouped(counts.repositories)}{" "}
            either way).
          </p>
        )}

        <p class="muted">
          {queue.oldest_queued_run ? (
            <>
              Oldest queued run:{" "}
              {queuedRunHref ? <a href={queuedRunHref}>{queuedRunLabel}</a> : queuedRunLabel} ·
              waiting since <RelativeTime value={stampValue(queue.oldest_queued_at)} />
            </>
          ) : (
            "No run is waiting for a runner."
          )}
        </p>

        {props.maintenance ? (
          <div class="notice notice--brand">
            Maintenance pass: {grouped(props.maintenance.runs)} runs,{" "}
            {grouped(props.maintenance.jobs)} jobs, {grouped(props.maintenance.artifacts)} artifacts
            and {grouped(props.maintenance.notifications)} notifications pruned;{" "}
            {grouped(props.maintenance.requeued)} jobs re-queued and{" "}
            {grouped(props.maintenance.failed)} failed.
          </div>
        ) : null}

        <form method="post" action="/admin/maintenance" class="inline-form">
          <button class="btn" type="submit">
            Run maintenance now
          </button>
          <span class="muted">
            The retention pass and the job reaper run hourly on their own; this runs them
            immediately and reports what they did.
          </span>
        </form>

        {overview.store.corruption ? (
          <div class="notice notice--fail">Store corruption: {overview.store.corruption}</div>
        ) : null}
        {overview.registry.error ? (
          <div class="notice notice--fail">Registry: {overview.registry.error}</div>
        ) : null}

        <h3>Recorded</h3>
        <dl class="fact-list">
          <dt>Users</dt>
          <dd>{grouped(counts.users)}</dd>
          <dt>Groups</dt>
          <dd>{grouped(counts.groups)}</dd>
          <dt>Teams</dt>
          <dd>{grouped(counts.teams)}</dd>
          <dt>Issues</dt>
          <dd>{grouped(counts.issues)}</dd>
          <dt>Pull requests</dt>
          <dd>{grouped(counts.pulls)}</dd>
          <dt>Runs</dt>
          <dd>
            {grouped(counts.runs.total)} — {grouped(counts.runs.queued)} queued,{" "}
            {grouped(counts.runs.running)} running, {grouped(counts.runs.failed)} failed
          </dd>
          <dt>Jobs</dt>
          <dd>{grouped(counts.jobs.total)}</dd>
          <dt>Sessions</dt>
          <dd>{grouped(counts.sessions)}</dd>
          <dt>Notifications</dt>
          <dd>{grouped(counts.notifications)}</dd>
          <dt>Webhooks</dt>
          <dd>{grouped(counts.webhooks)}</dd>
          <dt>Artifacts</dt>
          <dd>
            {grouped(counts.artifacts.count)} · {sizeLabel(counts.artifacts.bytes)}
          </dd>
          <dt>Audit records</dt>
          <dd>{grouped(counts.audit)}</dd>
          <dt>Revoked tokens</dt>
          <dd>{grouped(counts.revocations)}</dd>
        </dl>
      </SettingsCard>

      <SettingsCard title="Storage">
        <dl class="fact-list">
          <dt>Data directory</dt>
          <dd>
            <code>{overview.store.data_dir}</code>
          </dd>
          <dt>Total size</dt>
          <dd>{sizeLabel(overview.store.bytes)}</dd>
          <dt>Corruption</dt>
          <dd>{overview.store.corruption ?? "none"}</dd>
        </dl>

        {overview.store.records.length === 0 ? (
          <p class="muted">No collection has written a record yet.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">
                Record collections in the data directory, largest first
              </caption>
              <thead>
                <tr>
                  <th scope="col">Collection</th>
                  <th scope="col" class="col-number">
                    Records
                  </th>
                  <th scope="col" class="col-number">
                    Size
                  </th>
                </tr>
              </thead>
              <tbody>
                {overview.store.records.map((record) => (
                  <tr>
                    <td>
                      <code>{record.name}</code>
                    </td>
                    <td class="col-number">{grouped(record.count)}</td>
                    <td class="col-number">{sizeLabel(record.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {overview.store.records
          .filter((record) => record.count > RECORDS_WARNING)
          .map((record) => (
            <p class="console-warning">
              {record.name} holds {grouped(record.count)} records. D7 names 100 000 in one
              collection as the point to reconsider a database, and this one is past it.
            </p>
          ))}
        {overview.store.bytes > DATA_DIR_WARNING ? (
          <p class="console-warning">
            The data directory is {sizeLabel(overview.store.bytes)}. D7 names 1 GiB as the other
            point to reconsider a database: the projection holds every record in memory.
          </p>
        ) : null}
      </SettingsCard>

      <SettingsCard title="Enroute">
        <dl class="fact-list">
          <dt>Endpoint</dt>
          <dd>
            <code>{overview.enroute.endpoint}</code>
          </dd>
          <dt>Reachable</dt>
          <dd>{overview.enroute.reachable ? "yes" : "no"}</dd>
          <dt>Latency</dt>
          <dd>
            {overview.enroute.latency_ms === null ? "—" : `${overview.enroute.latency_ms} ms`}
          </dd>
          <dt>Last error</dt>
          <dd>{overview.enroute.error ?? "none"}</dd>
        </dl>
        <p class="muted">
          Enroute serves Git and holds the refs; this panel only asks whether it answers, because
          the registry's own cache can be older than that answer.
        </p>
      </SettingsCard>

      <SettingsCard title="Queue and runs">
        <div class="stats">
          <div class="stat">
            <div class="stat__n">{grouped(queue.queued)}</div>
            <div class="stat__k">jobs queued</div>
          </div>
          <div class="stat">
            <div class="stat__n">{grouped(queue.running)}</div>
            <div class="stat__k">jobs running</div>
          </div>
          <div class="stat">
            <div class="stat__n">{grouped(counts.runs.failed)}</div>
            <div class="stat__k">runs failed</div>
          </div>
          <div class="stat">
            <div class="stat__n">{grouped(queue.stalled)}</div>
            <div class="stat__k">stalled</div>
          </div>
        </div>
        <p class="muted">
          {grouped(counts.runs.total)} runs and {grouped(counts.jobs.total)} jobs recorded;{" "}
          {grouped(counts.runs.queued)} runs still queued and {grouped(counts.runs.running)}{" "}
          running.
        </p>
        {queue.stalled > 0 ? (
          <p class="console-warning">
            {grouped(queue.stalled)} {queue.stalled === 1 ? "job is" : "jobs are"} stalled: the
            lease expired and no worker renewed it. The next worker that asks for work re-queues{" "}
            {queue.stalled === 1 ? "it" : "them"} (three attempts, then the run fails), so a count
            that does not fall means no worker is asking — start one with{" "}
            <code>docker compose up -d runner</code>.
          </p>
        ) : (
          <p class="muted">
            Nothing is stalled: every running job holds a lease a worker is renewing.
          </p>
        )}
      </SettingsCard>
    </>
  );
}
