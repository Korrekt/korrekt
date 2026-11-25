import { StatusMessage } from "./page-layout";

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
            <script
              dangerouslySetInnerHTML={{
                __html: `(() => {
  const group = document.getElementById("device-code-boxes");
  if (!group) return;
  const boxes = Array.from(group.querySelectorAll("input"));
  const form = group.closest("form");
  const complete = () => boxes.every((box) => box.value);
  const maybeSubmit = () => {
    if (complete() && form) setTimeout(() => form.requestSubmit(), 120);
  };
  const fillFrom = (start, text) => {
    const chars = text.toUpperCase().replace(/[^A-Z0-9]/g, "").split("");
    let index = start;
    for (const char of chars) {
      if (index >= boxes.length) break;
      boxes[index].value = char;
      index += 1;
    }
    boxes[Math.min(index, boxes.length - 1)].focus();
    if (index >= boxes.length) boxes[boxes.length - 1].blur();
    maybeSubmit();
  };
  boxes.forEach((box, index) => {
    box.addEventListener("input", () => {
      const value = box.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
      box.value = value.slice(-1);
      if (box.value && index < boxes.length - 1) boxes[index + 1].focus();
      maybeSubmit();
    });
    box.addEventListener("keydown", (event) => {
      if (event.key === "Backspace" && !box.value && index > 0) {
        boxes[index - 1].value = "";
        boxes[index - 1].focus();
        event.preventDefault();
      } else if (event.key === "ArrowLeft" && index > 0) {
        boxes[index - 1].focus();
        event.preventDefault();
      } else if (event.key === "ArrowRight" && index < boxes.length - 1) {
        boxes[index + 1].focus();
        event.preventDefault();
      }
    });
    box.addEventListener("paste", (event) => {
      const text = (event.clipboardData || window.clipboardData).getData("text");
      if (!text) return;
      event.preventDefault();
      fillFrom(index, text);
    });
  });
})();`,
              }}
            />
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
