import { RelativeTime, SETTINGS_NAV, SettingsCard, SettingsLayout, StatusMessage } from "./pages";

export interface GpgKeySummary {
  id: number;
  keyId: string;
  fingerprint?: string;
  emails: string[];
  createdAt: number;
}

export interface SshKeySummary {
  id: number;
  title: string;
  key: string;
  createdAt: number;
}

/**
 * The keys a person signs commits with (0086).
 *
 * Two formats, two lists: an OpenPGP key is an armored block and an SSH key is one line,
 * and pasting the wrong one into the wrong field is the mistake this page is shaped to
 * prevent. Nothing here holds a private key — the signature is made on the person's machine
 * and this page only registers the public half.
 */
export function SigningKeysPage(props: {
  gpgKeys: GpgKeySummary[];
  sshKeys: SshKeySummary[];
  flash?: string;
  error?: string;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="The public keys your commits are signed with. A registered key is what turns a signature into a verified badge."
      active="keys"
      items={SETTINGS_NAV}
    >
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}
      {props.error ? (
        <StatusMessage tone="fail">
          <span role="alert">{props.error}</span>
        </StatusMessage>
      ) : null}

      <SettingsCard title="GPG keys">
        <p class="muted">
          Paste the armored public key — the block that begins{" "}
          <code>-----BEGIN PGP PUBLIC KEY BLOCK-----</code>. Commits signed with the matching
          private key show <strong>Verified</strong> on their commit page.
        </p>
        {props.gpgKeys.length === 0 ? (
          <p class="muted">No GPG keys yet.</p>
        ) : (
          <ul class="list">
            {props.gpgKeys.map((key) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title mono">{key.fingerprint ?? key.keyId}</div>
                  <div class="list__meta">
                    <span>
                      {key.emails.length > 0 ? key.emails.join(", ") : "no address on it"}
                    </span>
                    <span>
                      · added <RelativeTime value={key.createdAt * 1000} />
                    </span>
                  </div>
                </div>
                <form method="post" action={`/settings/keys/gpg/${key.id}/delete`}>
                  <button class="btn btn--sm btn--quiet" type="submit">
                    Remove
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form method="post" action="/settings/keys/gpg" class="form">
          <label class="field">
            <span class="field__label">Public key</span>
            <textarea
              class="input textarea"
              name="armored_key"
              rows={6}
              required
              placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----"
            />
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add GPG key
            </button>
          </div>
        </form>
      </SettingsCard>

      <SettingsCard title="SSH signing keys">
        <p class="muted">
          For <code>git -c gpg.format=ssh</code>: paste the public half of the key you sign with,
          one line, as <code>ssh-ed25519 AAAA… comment</code>. An SSH key registered here is a
          signing key only — it cannot push, because there is no SSH transport.
        </p>
        {props.sshKeys.length === 0 ? (
          <p class="muted">No SSH signing keys yet.</p>
        ) : (
          <ul class="list">
            {props.sshKeys.map((key) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">{key.title}</div>
                  <div class="list__meta">
                    <span class="mono" style="overflow-wrap: anywhere">
                      {key.key.split(/\s+/)[0]} {(key.key.split(/\s+/)[1] ?? "").slice(0, 24)}…
                    </span>
                    <span>
                      · added <RelativeTime value={key.createdAt * 1000} />
                    </span>
                  </div>
                </div>
                <form method="post" action={`/settings/keys/ssh/${key.id}/delete`}>
                  <button class="btn btn--sm btn--quiet" type="submit">
                    Remove
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form method="post" action="/settings/keys/ssh" class="form">
          <label class="field">
            <span class="field__label">Public key</span>
            <input class="input" name="key" required placeholder="ssh-ed25519 AAAA… you@host" />
          </label>
          <label class="field">
            <span class="field__label">Title</span>
            <input class="input" name="title" placeholder="Laptop" />
          </label>
          <div class="form__actions">
            <button class="btn btn--primary" type="submit">
              Add SSH key
            </button>
          </div>
        </form>
      </SettingsCard>
    </SettingsLayout>
  );
}
