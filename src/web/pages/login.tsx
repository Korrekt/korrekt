import { Icon } from "../icons";

export function LoginPage(props: {
  oidc?: boolean;
  error?: string;
  next?: string;
  /** Passkeys need a browser ceremony; the button is rendered whenever one can run. */
  passkey?: boolean;
  /** The login a failed code attempt was made for, so the field is not emptied. */
  codeLogin?: string;
  notice?: string;
}) {
  return (
    <>
      <div class="auth-screen">
        <section class="auth-brand">
          <div class="brand">
            <span class="brand-mark">K</span>
            <span class="brand-name">Korrekt</span>
            <span class="brand-badge">ALPHA</span>
          </div>
          <div class="auth-hero">
            <div class="huge-k" aria-hidden="true">
              K
            </div>
            <h2 aria-label="Correct, we build.">
              Correct,
              <br />
              we{" "}
              <em class="rotor" id="slogan-rotor">
                build
              </em>
            </h2>
            <p>
              A self-hosted secure Git forge built on{" "}
              <a href="https://enroute.sh" rel="noreferrer noopener">
                Enroute
              </a>
              .
            </p>
          </div>
        </section>

        <section class="auth-panel">
          <div class="auth-card">
            <div class="tile-kicker">Sign in</div>
            <h1>Sign in to Korrekt</h1>
            {/* The approved sign-in says what its order means; without this the page
                asks the reader to guess why one row is yellow and the others are not. */}
            {props.passkey || props.oidc ? (
              <p class="lead">Passkeys first. A one-time code gets you in on a new device.</p>
            ) : (
              <p class="lead">A one-time code is the way in. Ask an administrator for one.</p>
            )}

            {props.error ? <div class="flash error">{props.error}</div> : null}
            {props.notice ? <div class="flash">{props.notice}</div> : null}

            {/* The approved sign-in leads with the passkey, because it is the only method
                that neither leaves the page nor waits for anybody. Single sign-on is the
                quiet row beside it, and the yellow goes to whichever one is the way in. */}
            {props.oidc ? (
              <a class={props.passkey ? "auth-method" : "auth-method primary"} href="/login?sso=1">
                <span class="method-icon">
                  <Icon name="globe" size={14} />
                </span>
                Continue with SSO{" "}
                <span class="arrow" aria-hidden="true">
                  <Icon name="arrow-right" size={16} />
                </span>
              </a>
            ) : null}

            {props.oidc && props.passkey ? <div class="divider">or</div> : null}

            {props.passkey ? (
              <>
                <button class="auth-method primary" type="button" id="passkey-signin">
                  <span class="method-icon">
                    <Icon name="key" size={15} />
                  </span>
                  Use a passkey{" "}
                  <span class="arrow" aria-hidden="true">
                    <Icon name="arrow-right" size={16} />
                  </span>
                </button>
                <p class="muted" id="passkey-signin-status" role="status"></p>
              </>
            ) : null}

            {props.oidc || props.passkey ? <div class="divider">or</div> : null}

            {/* A code is minted by a device that is already signed in, or by an
                administrator, and handed over out of band. Nothing is ever emailed: a
                mailbox is not a second factor, and treating it as one is how an account
                is taken over by whoever reads the mail. */}
            <form method="post" action="/login/code" class="form">
              {props.next ? <input type="hidden" name="next" value={props.next} /> : null}
              <label class="field">
                <span class="field__label">Login</span>
                <input
                  class="input"
                  name="login"
                  required
                  autocomplete="username"
                  value={props.codeLogin ?? ""}
                  placeholder="octocat"
                />
              </label>
              <label class="field">
                <span class="field__label">One-time code</span>
                <input
                  class="input mono"
                  name="code"
                  required
                  autocomplete="one-time-code"
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                />
                <span class="field__hint">
                  From a device that is already signed in, or from an administrator.
                </span>
              </label>
              <div class="form__actions">
                <button class="btn" type="submit">
                  Sign in with a code
                </button>
              </div>
            </form>

            {/* A sign-in page is a place people arrive at by accident — a link to a
                private page, a stale tab, a cancelled round trip to the identity
                provider. Without this there is no way out of it. */}
            <nav class="auth-exit" aria-label="Leave sign-in">
              <a href="/">Cancel and return</a>
            </nav>
          </div>
        </section>
      </div>
      {props.passkey ? (
        <script
          dangerouslySetInnerHTML={{
            __html: `(() => {
  const button = document.getElementById("passkey-signin");
  const status = document.getElementById("passkey-signin-status");
  if (!button || !status) return;
  const say = (text) => { status.textContent = text; };
  if (!window.PublicKeyCredential || !PublicKeyCredential.parseRequestOptionsFromJSON) {
    button.hidden = true;
    return;
  }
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
    button.disabled = true;
    try {
      say("Waiting for your authenticator\u2026");
      const { challengeId, options } = await post("/login/passkey/options");
      const credential = await navigator.credentials.get(
        PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey),
      );
      if (!credential) throw new Error("The authenticator returned nothing.");
      await post("/login/passkey", { challengeId, credential: credential.toJSON() });
      const next = ${JSON.stringify(props.next ?? "/")};
      window.location.assign(next);
    } catch (error) {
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
      ) : null}
      <script
        dangerouslySetInnerHTML={{
          __html: `(() => {
  const words = ["build", "create", "hack", "break", "invent", "ship", "fix", "maintain"];
  const rotor = document.getElementById("slogan-rotor");
  if (!rotor) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let index = 0;
  setInterval(() => {
    rotor.classList.add("swap");
    setTimeout(() => {
      index = (index + 1) % words.length;
      rotor.textContent = words[index];
      rotor.classList.remove("swap");
    }, 180);
  }, 2200);
})();`,
        }}
      />
    </>
  );
}
