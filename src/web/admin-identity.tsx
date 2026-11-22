import { PageHeader } from "./pages";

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
 * Identity providers and recovery, for an operator.
 *
 * Both are things only an administrator can do and only an administrator can undo: a
 * provider decides who may sign in at all, and a recovery code hands a locked-out person
 * their account back. Keeping them out of the console's read-only panels is the point —
 * these are the two actions on this page that change who can get in.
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
        <p class="flash" role="status">
          {props.flash}
        </p>
      ) : null}
      {props.error ? (
        <p class="flash error" role="alert">
          {props.error}
        </p>
      ) : null}

      <section class="settings-section">
        <h2>Providers</h2>
        <p class="muted">
          A disabled provider keeps its configuration and stops offering sign-in. Removing
          one does not unlink the accounts it created: they keep working with an emailed
          code or a passkey.
        </p>
        {props.providers.length === 0 ? (
          <p class="muted">No providers configured. Sign-in is by emailed code or passkey.</p>
        ) : (
          <ul class="simple-list">
            {props.providers.map((provider) => (
              <li>
                <div>
                  <strong>{provider.name}</strong>
                  {provider.enabled ? null : <span class="pill">Disabled</span>}
                  <div class="muted">
                    <code>{provider.issuer}</code> · client <code>{provider.clientId}</code>
                    {provider.hasSecret ? "" : " · no secret (public client)"}
                  </div>
                  <div class="muted">
                    groups from <code>{provider.groupsClaim}</code>, unmapped groups are{" "}
                    {provider.unmappedGroups === "keep" ? "kept" : "dropped"}
                    {provider.autoProvision ? " · creates accounts on first sign-in" : ""}
                    {provider.autoLink ? " · links by verified address" : ""}
                  </div>
                </div>
                <form method="post" action="/admin/identity/providers/delete">
                  <input type="hidden" name="id" value={provider.id} />
                  <button class="button" type="submit">
                    Remove
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}

        <h3>Add a provider</h3>
        <form method="post" action="/admin/identity/providers" class="stack">
          <div class="field-row">
            <label>
              Name
              <input name="name" required placeholder="Example SSO" />
            </label>
            <label>
              Issuer
              <input name="issuer" required placeholder="https://idp.example.com" />
            </label>
          </div>
          <div class="field-row">
            <label>
              Client ID
              <input name="clientId" required />
            </label>
            <label>
              Client secret
              <input name="clientSecret" type="password" autocomplete="off" />
            </label>
          </div>
          <div class="field-row">
            <label>
              Groups claim
              <input name="groupsClaim" placeholder="groups" />
            </label>
            <label>
              Unmapped groups
              <select name="unmappedGroups">
                <option value="drop">Drop</option>
                <option value="keep">Keep</option>
              </select>
            </label>
          </div>
          <label class="check">
            <input type="checkbox" name="enabled" value="1" checked />
            Enabled
          </label>
          <label class="check">
            <input type="checkbox" name="autoProvision" value="1" checked />
            Create an account the first time someone signs in
          </label>
          <button class="button primary" type="submit">
            Add provider
          </button>
          <p class="muted">
            The redirect URI to register with the provider is
            <code>/auth/oidc/&lt;provider-id&gt;/callback</code> on this instance's public
            address.
          </p>
        </form>
      </section>

      <section class="settings-section">
        <h2>Account recovery</h2>
        <p class="muted">
          When someone has lost their authenticator and their mailbox, mint a one-time code
          and hand it over through a channel you both trust. It is shown once.
        </p>
        {props.minted ? (
          <div class="token-box">
            <p>
              Recovery code for <strong>{props.minted.login}</strong>:
            </p>
            <code>{props.minted.code}</code>
            <p class="muted">Expires at {new Date(props.minted.expiresAt * 1000).toUTCString()}.</p>
          </div>
        ) : null}
        <form method="post" action="/admin/identity/recovery" class="stack">
          <div class="field-row">
            <label>
              Login
              <input name="login" required placeholder="octocat" />
            </label>
            <label>
              Reason
              <input name="reason" placeholder="Lost phone, verified by video call" />
            </label>
          </div>
          <button class="button" type="submit">
            Mint a recovery code
          </button>
        </form>
      </section>
    </>
  );
}
