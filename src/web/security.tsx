import { RelativeTime, SETTINGS_NAV, SettingsCard, SettingsLayout, StatusMessage } from "./pages";

export interface PasskeySummary {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt?: number;
}

/**
 * Where a signed-in person manages the credentials that are not a password.
 *
 * The ceremony has to run in the browser — the private key never leaves the
 * authenticator — so this page carries the one client script in the settings area. It
 * talks to `/settings/security/passkeys*` rather than to the API host: the session
 * cookie is host-only on the web origin, so the web tier is the side holding the
 * credential and forwarding it.
 */
export function SecuritySettingsPage(props: {
  passkeys: PasskeySummary[];
  flash?: string;
  error?: string;
}) {
  return (
    <SettingsLayout
      title="Settings"
      description="How you prove who you are. A passkey signs you in without a code; nothing here asks for a password, because there is none."
      active="security"
      items={SETTINGS_NAV}
    >
      {props.flash ? <StatusMessage>{props.flash}</StatusMessage> : null}
      {props.error ? (
        <StatusMessage tone="fail">
          <span role="alert">{props.error}</span>
        </StatusMessage>
      ) : null}

      <SettingsCard title="Passkeys">
        <p class="muted">
          A passkey uses the unlock on this device and is bound to this forge's address, so a stolen
          copy cannot be replayed against another site. Adding one is also the quickest way back in
          when email is slow.
        </p>
        {props.passkeys.length === 0 ? (
          <p class="muted">No passkeys yet.</p>
        ) : (
          <ul class="list">
            {props.passkeys.map((passkey) => (
              <li class="list__row">
                <div class="list__main">
                  <div class="list__title">{passkey.name}</div>
                  <div class="list__meta">
                    <span>
                      added <RelativeTime value={passkey.createdAt * 1000} />
                    </span>
                    {passkey.lastUsedAt ? (
                      <span>
                        · last used <RelativeTime value={passkey.lastUsedAt * 1000} />
                      </span>
                    ) : (
                      <span>· not used yet</span>
                    )}
                  </div>
                </div>
                <a
                  class="btn btn--sm btn--quiet"
                  href={`/settings/security/passkeys/delete?id=${encodeURIComponent(passkey.id)}`}
                >
                  Remove {passkey.name}…
                </a>
              </li>
            ))}
          </ul>
        )}

        <div class="form__actions">
          <button class="btn btn--primary" type="button" id="passkey-add">
            Add a passkey
          </button>
          {/* A bordered secondary: `--quiet` has no chrome, so beside the primary it read
              as a heading for a list that is not there. */}
          <a class="btn" href="/settings/sessions">
            Signed-in browsers
          </a>
        </div>
        <p class="muted" id="passkey-status" role="status"></p>
        <noscript>
          <p class="muted">Adding a passkey needs JavaScript: the ceremony runs on this device.</p>
        </noscript>
        <script
          dangerouslySetInnerHTML={{
            __html: `(() => {
  const button = document.getElementById("passkey-add");
  const status = document.getElementById("passkey-status");
  if (!button || !status) return;
  const say = (text) => { status.textContent = text; };

  const post = async (path, body) => {
    const answer = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error(data.message || "The forge refused the request.");
    return data;
  };

  button.addEventListener("click", async () => {
    if (!window.PublicKeyCredential || !PublicKeyCredential.parseCreationOptionsFromJSON) {
      say("This browser cannot create passkeys.");
      return;
    }
    button.disabled = true;
    try {
      say("Waiting for your authenticator\u2026");
      const { challengeId, options } = await post("/settings/security/passkeys/options");
      const credential = await navigator.credentials.create(
        PublicKeyCredential.parseCreationOptionsFromJSON(options.publicKey),
      );
      if (!credential) throw new Error("The authenticator returned nothing.");
      const name = (window.prompt("Name this passkey", "This device") || "").slice(0, 60);
      await post("/settings/security/passkeys", {
        challengeId,
        name,
        credential: credential.toJSON(),
      });
      window.location.assign("/settings/security?status=added");
    } catch (error) {
      // A cancelled ceremony is not worth a red banner, but it is worth a line: silence
      // after a click reads as a broken button.
      say(
        error && error.name === "NotAllowedError"
          ? "Cancelled."
          : String((error && error.message) || error),
      );
      button.disabled = false;
    }
  });
})();`,
          }}
        />
      </SettingsCard>

      <SettingsCard title="Other ways to sign in">
        <ul class="list">
          <li class="list__row">
            <div class="list__main">
              <div class="list__title">Emailed code</div>
              <div class="list__meta">
                A single-use code sent to your primary address, valid for a few minutes.
              </div>
            </div>
          </li>
          <li class="list__row">
            <div class="list__main">
              <div class="list__title">Identity provider</div>
              <div class="list__meta">
                When this instance offers single sign-on, the provider link on the sign-in page
                links your account the first time you use it.
              </div>
            </div>
          </li>
        </ul>
        <p class="muted">
          Removing your last passkey is allowed: an emailed code still gets you in, and an account
          whose address stopped working is what account recovery exists for.
        </p>
      </SettingsCard>
    </SettingsLayout>
  );
}
