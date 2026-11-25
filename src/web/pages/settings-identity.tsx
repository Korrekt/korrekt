import { Empty } from "./markdown";
import { SETTINGS_NAV, SettingsCard, SettingsLayout } from "./page-layout";
import { RelativeTime } from "./time";

export function EmailSettingsPage(props: {
  emails: Array<{ email: string; primary: boolean; verified: boolean; visibility: string }>;
  mailAvailable: boolean;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="The addresses on your account, and which one Korrekt writes to."
      active="emails"
      items={SETTINGS_NAV}
    >
      <SettingsCard title="Addresses">
        {props.emails.length === 0 ? (
          <Empty>
            <p>No email address is on this account.</p>
            <p class="muted">
              Sign in through an identity provider that sends one, or add an address below.
            </p>
          </Empty>
        ) : (
          <ul class="list">
            {props.emails.map((entry) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">{entry.email}</div>
                  <div class="list__meta">
                    <span class={entry.primary ? "pill pill--brand" : "pill"}>
                      {entry.primary ? "primary" : "secondary"}
                    </span>
                    <span>{entry.verified ? "verified" : "not verified"}</span>
                    <span>· {entry.visibility}</span>
                  </div>
                </div>
                <div class="email-actions">
                  {!entry.primary && entry.verified ? (
                    <form method="post" action="/settings/emails/primary">
                      <input type="hidden" name="email" value={entry.email} />
                      <button class="btn btn--sm" type="submit">
                        Make primary
                      </button>
                    </form>
                  ) : null}
                  {!entry.primary ? (
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`/settings/emails/delete?email=${encodeURIComponent(entry.email)}`}
                    >
                      Remove {entry.email}…
                    </a>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Add an address">
        <form method="post" action="/settings/emails" class="form">
          <label class="field">
            <span class="field__label">Email address</span>
            <input class="input" name="email" type="email" required placeholder="you@example.com" />
            <span class="field__hint">
              {props.mailAvailable
                ? "A verification link is emailed to the new address. Until it is used, the address cannot become primary and is never mailed notifications."
                : "This installation has no mail relay, so no verification link can be sent. The address is stored unverified."}
            </span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}

/**
 * A user agent string is evidence, not a heading: it is long, it repeats itself, and no
 * one reads it at a glance. Name the browser and keep the raw string as the detail.
 */
function browserName(userAgent: string | undefined): string {
  if (!userAgent) return "Unknown browser";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\//.test(userAgent)
      ? "Opera"
      : /Firefox\//.test(userAgent)
        ? "Firefox"
        : /Chrome\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : /curl\//.test(userAgent)
              ? "curl"
              : null;
  const system = /Windows/.test(userAgent)
    ? "Windows"
    : /Android/.test(userAgent)
      ? "Android"
      : /iPhone|iPad/.test(userAgent)
        ? "iOS"
        : /Mac OS X|Macintosh/.test(userAgent)
          ? "macOS"
          : /Linux/.test(userAgent)
            ? "Linux"
            : null;
  if (!browser) return userAgent;
  return system ? `${browser} on ${system}` : browser;
}

export function SessionsPage(props: {
  sessions: Array<{
    id: string;
    createdAt: number;
    lastSeenAt: number;
    userAgent?: string;
    ip?: string;
    current: boolean;
  }>;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="Where you are signed in. Signing out everywhere revokes every session at once."
      active="sessions"
      items={SETTINGS_NAV}
    >
      <SettingsCard title="Signed-in browsers">
        {props.sessions.length === 0 ? (
          <p class="muted">Nothing recorded yet. Signing in again creates a session record.</p>
        ) : (
          <ul class="list">
            {props.sessions.map((session) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title" title={session.userAgent}>
                    {browserName(session.userAgent)}
                    {session.current ? <span class="pill pill--brand">This browser</span> : null}
                  </div>
                  <div class="list__meta">
                    <span>
                      started <RelativeTime value={session.createdAt * 1000} />
                    </span>
                    {session.ip ? <span>· {session.ip}</span> : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Sign out everywhere">
        <p class="muted">
          Every session for this account is revoked immediately, including this one. Access tokens
          are separate: revoke those under Access tokens.
        </p>
        <div class="form__actions row-gap">
          <a class="btn" href="/settings/sessions/revoke">
            Sign out everywhere…
          </a>
        </div>
      </SettingsCard>
    </SettingsLayout>
  );
}
