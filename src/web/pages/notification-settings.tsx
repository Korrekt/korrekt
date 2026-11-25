import { NOTIFICATION_REASONS } from "./audit";
import { SETTINGS_NAV, SettingsCard, SettingsLayout, StatusMessage } from "./page-layout";

export function NotificationSettingsPage(props: {
  available: boolean;
  email: boolean;
  events: Record<string, boolean>;
  address: string | null;
  saved: boolean;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="What Korrekt should tell you about, and where."
      active="notifications"
      items={SETTINGS_NAV}
    >
      {props.saved ? <StatusMessage>Notification settings saved.</StatusMessage> : null}

      <SettingsCard title="In-app">
        <p class="muted">
          Notifications always appear in <a href="/notifications">your list</a>. There is nothing to
          configure.
        </p>
      </SettingsCard>

      <SettingsCard title="Email">
        {props.available ? (
          <form method="post" action="/settings/notifications" class="form">
            <p class="muted">
              {props.address
                ? `Messages go to ${props.address}.`
                : "This installation has no address for you yet; ask an administrator to set one."}
            </p>
            <label class="check-row">
              <input type="checkbox" name="email" value="1" checked={props.email} />
              <span>Email me about the events below</span>
            </label>
            {/*
              The per-reason boxes show what is stored, not what would happen if the
              master switch were on: an account that never chose shows none, rather than
              six checked boxes under an unchecked "Email me". With email off the set is
              shown but disabled — it is configuration the reader can see and not
              currently reach.
            */}
            <fieldset class="field field--group" disabled={!props.email}>
              <legend class="field__label">Email me when</legend>
              {NOTIFICATION_REASONS.map((reason) => (
                <label class="check-row">
                  <input
                    type="checkbox"
                    name={`event_${reason.key}`}
                    value="1"
                    checked={props.events[reason.key] === true}
                  />
                  <span>
                    <b>{reason.label}</b> — {reason.detail}
                  </span>
                </label>
              ))}
            </fieldset>
            <div class="form__actions">
              <button class="btn btn--primary" type="submit">
                Save notification settings
              </button>
            </div>
          </form>
        ) : (
          <p class="muted">
            This installation has no mail relay configured, so email is unavailable. In-app
            notifications still work.
          </p>
        )}
      </SettingsCard>
    </SettingsLayout>
  );
}
