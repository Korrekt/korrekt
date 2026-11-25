import type { GroupSummary } from "./groups";
import type { GroupDeliverySummary, GroupHookSummary } from "./group-settings";
import { SettingsCard } from "./page-layout";
import { RelativeTime } from "./time";

/** The group-wide webhooks panel: one hook receives every owned repository's events. */
export function GroupWebhooks(props: {
  group: GroupSummary;
  canAdmin: boolean;
  webhooks?: GroupHookSummary[];
  deliveries?: GroupDeliverySummary[];
}) {
  if (!props.canAdmin) return null;
  return (
    <div class="stack" id="webhooks">
      <SettingsCard title="Webhooks">
        <p class="muted">
          One hook here receives the events of every repository this group owns, instead of one hook
          per repository. Deliveries are signed with the secret you give, and the same delivery log
          is kept.
        </p>

        {(props.webhooks ?? []).length === 0 ? (
          <p class="muted">No webhooks yet.</p>
        ) : (
          <ul class="list">
            {(props.webhooks ?? []).map((hook) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    <code>{hook.url}</code>
                  </div>
                  <div class="list__meta">
                    <span>{hook.events.join(", ")}</span>
                    {hook.active ? null : <span>· paused</span>}
                    <span>
                      {hook.lastStatus === undefined
                        ? "· never delivered"
                        : `· last response ${hook.lastStatus || "none"}`}
                    </span>
                  </div>
                </div>
                <div class="list__end">
                  <form
                    method="post"
                    action={`/groups/${props.group.login}/settings/hooks/${hook.id}/ping`}
                  >
                    <button class="btn btn--sm" type="submit">
                      Send a ping
                    </button>
                  </form>
                  <a
                    class="btn btn--sm btn--quiet"
                    href={`/groups/${props.group.login}/settings/hooks/${hook.id}/delete`}
                  >
                    Delete webhook…
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}

        {(props.deliveries ?? []).length > 0 ? (
          <div class="table-scroll">
            <table class="table">
              <caption class="visually-hidden">The last deliveries of this group's hooks</caption>
              <thead>
                <tr>
                  <th scope="col">Result</th>
                  <th scope="col">Event</th>
                  <th scope="col">Response</th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                {(props.deliveries ?? []).map((delivery) => (
                  <tr>
                    <td>{delivery.ok ? "delivered" : "failed"}</td>
                    <td>{delivery.event}</td>
                    <td>
                      {/* The raw error is a sentence; a page of it helps nobody. */}
                      {delivery.status === 0
                        ? (delivery.error ?? "no response").slice(0, 90)
                        : delivery.status}
                    </td>
                    <td>
                      <RelativeTime value={delivery.at * 1000} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </SettingsCard>

      <SettingsCard title="Add a webhook">
        <form method="post" action={`/groups/${props.group.login}/settings/hooks`} class="form">
          <label class="field">
            <span class="field__label">Payload URL</span>
            <input
              class="input"
              name="url"
              type="url"
              required
              placeholder="https://example.com/hook"
            />
          </label>
          <label class="field">
            <span class="field__label">Secret</span>
            <input
              class="input"
              name="secret"
              type="password"
              placeholder="used to sign each delivery"
            />
          </label>
          <fieldset class="field field--group">
            <legend class="field__label">Events</legend>
            {["push", "issues", "issue_comment", "pull_request", "release"].map((event) => (
              <label class="check-row">
                <input type="checkbox" name="events" value={event} checked={event === "push"} />
                <span>{event}</span>
              </label>
            ))}
            <label class="check-row">
              <input type="checkbox" name="events" value="*" />
              <span>everything</span>
            </label>
          </fieldset>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add webhook
            </button>
          </div>
        </form>
      </SettingsCard>
    </div>
  );
}
