import { Icon } from "../icons";
import type { AccessTokenRecord } from "../../store/types";
import { TOKEN_SCOPES, type TokenScope } from "../../auth/scopes";
import { SETTINGS_NAV, SettingsCard, SettingsLayout, StatusMessage } from "./page-layout";
import { RelativeTime } from "./time";

/**
 * What each scope grants, in the words `docs/user/api.md` uses for the same list. The
 * vocabulary is the code's (`src/auth/scopes.ts`); only the sentence is the page's.
 */
const SCOPE_HINTS: Record<TokenScope, string> = {
  repo: "Repository data: private reads, all writes, issues, pulls, releases, search, checks and Git.",
  "read:org": "Reading organisations, their members and their teams, and /user/orgs.",
  "admin:repo_hook": "Repository and organisation webhooks, deliveries and test pings.",
  workflow: "Starting, cancelling and re-running a pipeline.",
  delete_repo: "Deleting a repository. Deleting a hook or a branch is not this scope.",
  user: "Your own profile, emails, passkeys, follows, stars and notification preferences.",
};

/** Unix seconds as a relative time; `—` when the fact has not happened. */
function TokenTime(props: { at?: number }) {
  if (props.at === undefined) return <span class="muted">—</span>;
  return <RelativeTime value={new Date(props.at * 1000).toISOString()} />;
}

/**
 * Access tokens (0067). The table is the reason tokens moved into the registry: it can
 * only be drawn because a token is a row, not a signed claim. The plaintext is shown here
 * once, in the response to the POST that created it, and never stored.
 *
 * The page has no head action: the form's own submit is the one primary. A yellow anchor
 * down to a yellow submit put two buttons called Create token on the same screen, and only
 * one of them creates anything.
 */
export function TokensPage(props: {
  tokens: AccessTokenRecord[];
  revoked: AccessTokenRecord[];
  token?: string;
  flash?: string;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="Tokens act as you. Give each one an expiry you will remember to renew."
      active="tokens"
      items={SETTINGS_NAV}
    >
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}

      {props.token ? (
        <SettingsCard title="Your new token">
          <div class="notice">
            <Icon name="lock" size={20} />
            <div>
              This is the only time it is shown. Copy it now: the forge keeps a hash, so nobody —
              not even an administrator — can read it again.
            </div>
          </div>
          <input
            class="input mono"
            value={props.token}
            readonly
            autocomplete="off"
            spellcheck={false}
            aria-label="Your new access token"
          />
          <p class="field__hint">Treat it like a password, and store it where one goes.</p>
        </SettingsCard>
      ) : null}

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">
            Active tokens <span class="pill">{props.tokens.length}</span>
          </h2>
          <div class="cluster">
            <span class="muted small">Shown once at creation, never again</span>
          </div>
        </div>
        {/* The tight body is for a table that reaches the card's edges; an empty state is
            a sentence, so it takes the card's own inset instead of none. */}
        {props.tokens.length === 0 ? (
          <div class="card__body">
            <p class="muted">
              No active tokens. Create one for <code class="mono">gh</code> or a script.
            </p>
          </div>
        ) : (
          <div class="card__body card__body--tight">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Scopes</th>
                  <th scope="col">Last used</th>
                  <th scope="col">Expires</th>
                  <th scope="col">
                    <span class="visually-hidden">Revoke</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {props.tokens.map((token) => (
                  <tr>
                    <td>
                      <b>{token.name}</b>
                      <div class="muted small">
                        Created <TokenTime at={token.createdAt} />
                      </div>
                    </td>
                    <td>
                      <span class="cluster cluster--tight">
                        {token.scopes.map((scope) => (
                          <span class="pill pill--plain">{scope}</span>
                        ))}
                      </span>
                    </td>
                    <td class="muted">
                      {token.lastUsedAt === undefined ? (
                        "Never"
                      ) : (
                        <TokenTime at={token.lastUsedAt} />
                      )}
                    </td>
                    <td class="muted">
                      <TokenTime at={token.expiresAt} />
                    </td>
                    {/* A quiet row action and a solid confirmation, which is the framework's
                        rule for anything destructive (README, "Destructive action"). */}
                    <td style="text-align: right">
                      <a
                        class="btn btn--sm btn--quiet"
                        href={`/settings/tokens/${encodeURIComponent(token.id)}/revoke`}
                      >
                        Revoke
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div class="card__foot">
          <span class="muted small">The forge stores only a hash of each secret.</span>
        </div>
      </section>

      <SettingsCard title="Create a token" id="create-token">
        <form method="post" action="/settings/tokens" class="form">
          <div class="notice">
            <Icon name="lock" size={20} />
            <div>
              A token is a password: anyone who reads it can act as you until it expires. Prefer{" "}
              <code class="mono">gh auth login</code>, which uses the device flow instead.
            </div>
          </div>
          <label class="field">
            <span class="field__label">Name</span>
            <input class="input" name="name" placeholder="Laptop" required maxlength={80} />
            <span class="field__hint">Something you will recognise in six months.</span>
          </label>
          <label class="field">
            <span class="field__label">Expiry</span>
            <input
              class="input input--narrow num"
              name="days"
              type="number"
              min="1"
              max="365"
              value="90"
            />
            <span class="field__hint">Days from today. One year at most.</span>
          </label>
          <fieldset class="field field--group">
            <legend class="field__label">Scopes</legend>
            {TOKEN_SCOPES.map((scope) => (
              <label class="check-row">
                <input type="checkbox" name="scope" value={scope} checked />
                <span>
                  <code class="mono">{scope}</code> — {SCOPE_HINTS[scope]}
                </span>
              </label>
            ))}
            <p class="field__hint">
              All six unless you untick one. A token is a ceiling under your account, never a grant:
              a scope narrows what the token reaches, and your own access still decides the rest.
              Pick at least one.
            </p>
          </fieldset>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Create token
            </button>
          </div>
        </form>
      </SettingsCard>

      <section class="card">
        <div class="card__head">
          <h2 class="card__title">Revoked tokens</h2>
        </div>
        {props.revoked.length === 0 ? (
          <div class="card__body">
            <p class="muted">Nothing revoked.</p>
          </div>
        ) : (
          <div class="card__body card__body--tight">
            <table class="table">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Revoked</th>
                </tr>
              </thead>
              <tbody>
                {props.revoked.map((token) => (
                  <tr>
                    <td>{token.name}</td>
                    <td class="muted">
                      <TokenTime at={token.revokedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </SettingsLayout>
  );
}
