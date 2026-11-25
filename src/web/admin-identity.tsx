import { PageHeader, SettingsCard } from "./pages";

export interface AdminProvider {
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  groupsClaim: string;
  unmappedGroups: "keep" | "drop";
  autoProvision: boolean;
  autoLink: boolean;
  enabled: boolean;
}

/**
 * Identity providers and one-time codes, for an operator.
 *
 * Both are things only an administrator can do and only an administrator can undo: a
 * provider decides who may sign in at all, and a one-time code hands an account back to a
 * person who has no device and no second way in. Keeping them out of the console's
 * read-only panels is the point — these are the two actions that change who can get in.
 */
export function AdminIdentityPage(props: {
  providers: AdminProvider[];
  minted?: { login: string; code: string; expiresAt: number };
  error?: string;
  flash?: string;
}) {
  return (
    <>
      <PageHeader
        title="Identity"
        description="Who may sign in, and how they get back in when they cannot."
      />
      <p class="muted">
        Back to <a href="/admin">the console</a>.
      </p>

      {props.flash ? (
        <p class="notice notice--brand" role="status">
          {props.flash}
        </p>
      ) : null}
      {props.error ? (
        <p class="notice notice--fail" role="alert">
          {props.error}
        </p>
      ) : null}

      <SettingsCard title="Providers">
        <p class="muted">
          A disabled provider keeps its configuration and stops offering sign-in. Removing one does
          not unlink the accounts it created: they keep working with a passkey, or with a one-time
          code an administrator mints.
        </p>
        {props.providers.length === 0 ? (
          <p class="muted">No providers configured. Sign-in is by passkey or a one-time code.</p>
        ) : (
          <ul class="list">
            {props.providers.map((provider) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">
                    {provider.name}
                    {provider.enabled ? null : <span class="pill">Disabled</span>}
                  </div>
                  <div class="list__meta">
                    <code>{provider.issuer}</code> · client <code>{provider.clientId}</code>
                    {provider.hasSecret ? "" : " · no secret (public client)"}
                  </div>
                  <div class="list__meta">
                    groups from <code>{provider.groupsClaim}</code>, unmapped groups are{" "}
                    {provider.unmappedGroups === "keep" ? "kept" : "dropped"}
                    {provider.autoProvision ? " · creates accounts on first sign-in" : ""}
                    {provider.autoLink ? " · links by verified address" : ""}
                  </div>
                </div>
                <div class="list__end">
                  <a
                    class="btn btn--sm btn--quiet"
                    href={`/admin/identity/providers/delete?id=${encodeURIComponent(provider.id)}`}
                  >
                    Remove {provider.name}…
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SettingsCard>

      <SettingsCard title="Add a provider">
        <form method="post" action="/admin/identity/providers" class="form">
          <div class="field-row">
            <label class="field">
              <span class="field__label">Name</span>
              <input class="input" name="name" required placeholder="Example SSO" />
            </label>
            <label class="field">
              <span class="field__label">Issuer</span>
              <input class="input" name="issuer" required placeholder="https://idp.example.com" />
            </label>
          </div>
          <div class="field-row">
            <label class="field">
              <span class="field__label">Client ID</span>
              <input class="input" name="clientId" required />
            </label>
            <label class="field">
              <span class="field__label">Client secret</span>
              <input class="input" name="clientSecret" type="password" autocomplete="off" />
            </label>
          </div>
          <div class="field-row">
            <label class="field">
              <span class="field__label">Groups claim</span>
              <input class="input" name="groupsClaim" placeholder="groups" />
            </label>
            <label class="field">
              <span class="field__label">Unmapped groups</span>
              <select class="select" name="unmappedGroups">
                <option value="drop">Drop</option>
                <option value="keep">Keep</option>
              </select>
            </label>
          </div>
          <label class="check-row">
            <input type="checkbox" name="enabled" value="1" checked />
            <span>Enabled</span>
          </label>
          <label class="check-row">
            <input type="checkbox" name="autoProvision" value="1" checked />
            <span>Create an account the first time someone signs in</span>
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add provider
            </button>
          </div>
          <p class="field__hint">
            The redirect URI to register with the provider is
            <code>/auth/oidc/&lt;provider-id&gt;/callback</code> on this instance's public address.
          </p>
        </form>
      </SettingsCard>

      <SettingsCard title="Create an account">
        <p class="muted">
          A deployment with no identity provider has no other way to make an account. The person
          signs in with the code below and enrols a passkey — there is no password, and nothing is
          sent by email.
        </p>
        <form method="post" action="/admin/identity/accounts" class="form">
          <div class="field-row">
            <label class="field">
              <span class="field__label">Login</span>
              <input class="input" name="login" required placeholder="octocat" />
            </label>
            <label class="field">
              <span class="field__label">Display name</span>
              <input class="input" name="displayName" placeholder="Octo Cat" />
            </label>
          </div>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Create account and show its code
            </button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="One-time sign-in codes">
        <p class="muted">
          When someone cannot sign in — a lost authenticator, no second device — mint a one-time
          code and hand it over through a channel you both trust. It is shown once, works once, and
          expires after a day. Nothing is sent by email.
        </p>
        {props.minted ? (
          <div class="notice">
            <div>
              <p>
                One-time code for <strong>{props.minted.login}</strong>:
              </p>
              <p class="mono">
                <code>{props.minted.code}</code>
              </p>
              <p class="muted">
                Expires at {new Date(props.minted.expiresAt * 1000).toUTCString()}.
              </p>
            </div>
          </div>
        ) : null}
        <form method="post" action="/admin/identity/sign-in-codes" class="form">
          <div class="field-row">
            <label class="field">
              <span class="field__label">Login</span>
              <input class="input" name="login" required placeholder="octocat" />
            </label>
            <label class="field">
              <span class="field__label">Reason</span>
              <input class="input" name="reason" placeholder="Lost phone, verified by video call" />
            </label>
          </div>
          <div class="form__actions">
            <button class="btn" type="submit">
              Mint a one-time code
            </button>
          </div>
        </form>
      </SettingsCard>
    </>
  );
}
