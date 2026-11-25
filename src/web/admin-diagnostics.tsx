import { EXPECTED_SCHEMA_VERSION } from "../store/schema";
import { PageHeader, SettingsCard } from "./pages";

/**
 * What the store and the queues are doing, for an operator (0007, 0025).
 *
 * The route has answered this since the store grew leases; nothing rendered it, so the
 * only way to see a stuck queue or a schema that disagrees with the binary was to call the
 * API by hand. Every value here is the answer's, including the ones that are absent: a
 * store that did not answer its status endpoint says so rather than rendering zeros.
 */
export interface DiagnosticsAnswer {
  schema: { stored: number | null; corruption: string | null };
  queues: Array<{ kind: string; state: string; count: number; oldest_age_seconds: number }>;
  store: {
    leader: string | null;
    state: string | null;
    applied_index: number | null;
    last_log_index: number | null;
  } | null;
}

function ageLabel(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

export function AdminDiagnosticsPage(props: {
  answer?: DiagnosticsAnswer;
  failure?: { message?: string };
}) {
  const answer = props.answer;
  const stored = answer?.schema.stored ?? null;
  const expected = EXPECTED_SCHEMA_VERSION;
  const corruption = answer?.schema.corruption ?? null;
  const store = answer?.store ?? null;
  const lag =
    store?.applied_index != null && store.last_log_index != null
      ? store.last_log_index - store.applied_index
      : null;

  return (
    <div class="settings wide">
      <PageHeader
        title="Diagnostics"
        description="The store's schema, its leader, and the work waiting in its queues."
        actions={
          <a class="btn" href="/admin">
            Admin
          </a>
        }
      />

      {props.failure ? (
        <p class="notice notice--fail" role="alert">
          {props.failure.message ?? "The diagnostics could not be read."}
        </p>
      ) : null}

      {corruption ? (
        <p class="notice notice--fail" role="alert">
          The store reported corruption: {corruption}. This instance refuses to serve; restore a
          snapshot before it is offered traffic again.
        </p>
      ) : null}

      <SettingsCard title="Schema">
        {stored === null ? (
          <p class="notice notice--warn">
            The store did not report its schema version. That is expected only on the JSONL
            development store.
          </p>
        ) : stored === expected ? (
          <p>
            The store is at schema <code>{stored}</code>, which is what this binary expects.
          </p>
        ) : (
          <p class="notice notice--fail">
            The store is at schema <code>{stored}</code> and this binary speaks{" "}
            <code>{expected}</code>. Migrations run on boot under a store-side lock; a replica whose
            version does not match refuses to serve.
          </p>
        )}
        <p class="muted">
          {corruption
            ? "Corruption was found: see the banner above."
            : "No corruption was found in the store's log."}
        </p>
      </SettingsCard>

      <SettingsCard title="Store">
        {!store ? (
          <p class="notice notice--warn">
            The store did not answer its status endpoint. Reads and writes may still work; the
            question this page asks is the leader's own report.
          </p>
        ) : (
          <dl class="con__facts">
            <div class="con__fact">
              <dt>Leader</dt>
              <dd>{store.leader ?? "unknown"}</dd>
            </div>
            <div class="con__fact">
              <dt>State</dt>
              <dd>{store.state ?? "unknown"}</dd>
            </div>
            <div class="con__fact">
              <dt>Applied</dt>
              <dd>
                {store.applied_index ?? "unknown"} of {store.last_log_index ?? "unknown"}
                {lag !== null && lag > 0 ? ` · ${lag} entries behind` : ""}
              </dd>
            </div>
          </dl>
        )}
      </SettingsCard>

      <SettingsCard title="Queues">
        <p class="muted">
          Webhooks, email and merge-queue entries are claimed under a lease. A row that stays
          queued, or one whose oldest entry keeps ageing, is work nobody is picking up.
        </p>
        {!answer ? (
          <p class="notice notice--warn">The queues could not be read.</p>
        ) : answer.queues.length === 0 ? (
          <p class="muted">No leased work is waiting.</p>
        ) : (
          <div class="table-scroll">
            <table class="table">
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>State</th>
                  <th>Count</th>
                  <th>Oldest</th>
                </tr>
              </thead>
              <tbody>
                {answer.queues.map((queue) => (
                  <tr>
                    <td>
                      <code>{queue.kind}</code>
                    </td>
                    <td>{queue.state}</td>
                    <td class="num">{queue.count}</td>
                    <td>{ageLabel(queue.oldest_age_seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SettingsCard>
    </div>
  );
}
