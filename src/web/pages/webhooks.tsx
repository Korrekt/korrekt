import { Empty } from "./markdown";
import { PageHeader } from "./page-layout";
import { RelativeTime } from "./time";
import type { RepoSummary } from "./visibility";

export interface ProtectionSummary {
  pattern: string;
  allow_direct_push: boolean;
  block_force: boolean;
  block_delete: boolean;
  required_approvals: number;
  dismiss_stale: boolean;
  /** 0102: every review thread must be resolved before this branch merges. */
  require_thread_resolution?: boolean;
  approval_rules?: Array<{ teams: string[]; min_approvals: number }>;
}

export interface WebhookSummary {
  id: number;
  config: { url: string };
  events: string[];
  active: boolean;
  last_response?: { code: number | null; status: string };
}

export interface WebhookDeliverySummary {
  guid: string;
  event: string;
  action: string | null;
  status: string;
  status_code: number;
  created_at: string;
  error?: string;
}

export function HookDeliveriesPage(props: {
  repo: RepoSummary & { full_name: string };
  hook: WebhookSummary;
  deliveries: WebhookDeliverySummary[];
}) {
  return (
    <>
      <PageHeader
        title="Webhook deliveries"
        description={props.hook.config.url}
        actions={
          <a class="btn" href={`/${props.repo.full_name}/settings`}>
            Repository settings
          </a>
        }
      />
      {props.deliveries.length === 0 ? (
        <Empty>No deliveries yet.</Empty>
      ) : (
        <section class="card">
          <ul class="list">
            {props.deliveries.map((delivery) => (
              <li class="list__row">
                <span class={`pill ${delivery.status === "OK" ? "pill--open" : "pill--fail"}`}>
                  {delivery.status === "OK"
                    ? `${delivery.status_code} OK`
                    : `${delivery.status_code || "no response"} failed`}
                </span>
                <div class="list__main">
                  <div class="list__title">
                    {delivery.event}
                    {delivery.action ? ` · ${delivery.action}` : ""}
                  </div>
                  <div class="list__meta">
                    <RelativeTime value={delivery.created_at} />
                    {delivery.error ? <span>{delivery.error}</span> : null}
                  </div>
                </div>
                <div class="list__end">
                  <form
                    method="post"
                    action={`/${props.repo.full_name}/settings/hooks/${props.hook.id}/deliveries/${delivery.guid}/redeliver`}
                  >
                    <button class="btn btn--sm" type="submit">
                      Redeliver
                    </button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
