import { StatusMessage } from "./page-layout";
import { DEVICE_CODE_SCRIPT } from "../page-scripts";

export function DevicePage(props: {
  login: string | null;
  userCode?: string;
  error?: string;
  approved?: boolean;
  next?: string;
}) {
  return (
    <div class="device-page">
      <div class="auth-card wide">
        <div class="tile-kicker">Device sign-in</div>
        <h1>Connect a device</h1>
        <p class="lead">
          Enter the code a client is showing you — <code>gh auth login</code> prints one.
        </p>

        {props.approved ? (
          <StatusMessage>
            Approved. The device now has its own token; you can close this window.
          </StatusMessage>
        ) : props.login ? (
          <form method="post" action="/login/device" class="stack">
            <fieldset class="code-field">
              <legend>Code</legend>
              <div class="code-boxes" id="device-code-boxes">
                {Array.from({ length: 8 }, (_, index) => {
                  const chars = (props.userCode ?? "").replace(/[^A-Za-z0-9]/g, "");
                  return (
                    <input
                      name={`c${index + 1}`}
                      value={chars[index] ?? ""}
                      maxlength={1}
                      required
                      autocomplete={index === 0 ? "one-time-code" : "off"}
                      autocapitalize="characters"
                      spellcheck={false}
                      aria-label={`Character ${index + 1} of 8`}
                    />
                  );
                })}
              </div>
              <p class="muted code-hint">
                Eight characters, letters and digits. The dash is not part of the code.
              </p>
            </fieldset>
            {props.error ? (
              <p class="notice notice--fail" role="alert">
                {props.error}
              </p>
            ) : null}
            <div class="cluster">
              <button class="btn btn--primary" type="submit">
                Approve this device
              </button>
              <a class="btn" href="/">
                Cancel
              </a>
            </div>
            <script dangerouslySetInnerHTML={{ __html: DEVICE_CODE_SCRIPT }} />
          </form>
        ) : (
          <p>
            <a href={`/login?next=${encodeURIComponent(props.next ?? "/login/device")}`}>Sign in</a>{" "}
            to approve this device, or <a href="/">cancel</a>.
          </p>
        )}

        <p class="muted">
          A device token carries your groups, so it can read and write everything you can. It is a
          personal access token: revoke it under <a href="/settings/tokens">Access tokens</a> and
          the next request with it is refused.
        </p>
      </div>
    </div>
  );
}
