/**
 * Inline scripts a single page writes, as constants rather than literals in the component.
 *
 * The Content-Security-Policy allows inline script by the SHA-256 of its text, so every
 * script the web tier writes is listed in one place (`src/web/csp.ts`) and hashed there.
 * A script written as a template literal inside a component could not be hashed, and a
 * page whose script is not in that list simply does not run.
 */

/** The passkey button on the sign-in page. `next` is read from the button's own data. */
export const LOGIN_PASSKEY_SCRIPT = `(() => {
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
      say("Waiting for your authenticator…");
      const { challengeId, options } = await post("/login/passkey/options");
      const credential = await navigator.credentials.get(
        PublicKeyCredential.parseRequestOptionsFromJSON(options.publicKey),
      );
      if (!credential) throw new Error("The authenticator returned nothing.");
      await post("/login/passkey", { challengeId, credential: credential.toJSON() });
      window.location.assign(button.getAttribute("data-next") || "/");
    } catch (error) {
      say(
        error && error.name === "NotAllowedError"
          ? "Cancelled."
          : String((error && error.message) || error),
      );
      button.disabled = false;
    }
  });
})();`;

/** The rotating verb on the sign-in page. */
export const LOGIN_SLOGAN_SCRIPT = `(() => {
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
})();`;

/** Adding a passkey from the security settings page. */
export const SECURITY_PASSKEY_SCRIPT = `(() => {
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
      say("Waiting for your authenticator…");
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
})();`;

/** The branch picker on a repository page. */
export const REPO_REF_SWITCH_SCRIPT = `(function () {
  var select = document.getElementById("ref-switch");
  if (!select) return;
  select.addEventListener("change", function () {
    window.location.href = select.getAttribute("data-base") + "/tree/" + encodeURIComponent(select.value);
  });
})();`;

/** The eight boxes of the device-approval code. */
export const DEVICE_CODE_SCRIPT = `(() => {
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
})();`;

/** Brings the current row of the rail's scroll box into view on a console page. */
export const CONSOLE_RAIL_SCRIPT = `(function () {
  var rail = document.querySelector(".console-rail");
  if (!rail) return;
  var active = rail.querySelector('.rail-link[aria-current="page"]');
  if (!active) return;
  var box = rail.getBoundingClientRect();
  var row = active.getBoundingClientRect();
  if (row.top < box.top || row.bottom > box.bottom) {
    rail.scrollTop = active.offsetTop - rail.clientHeight / 2;
  }
})();`;

/** A select that submits its form when the choice changes (the issue-template picker). */
export const AUTOSUBMIT_SELECT_SCRIPT = `(function () {
  var selects = document.querySelectorAll("select[data-autosubmit]");
  for (var i = 0; i < selects.length; i++) {
    selects[i].addEventListener("change", function () {
      if (this.form) this.form.submit();
    });
  }
})();`;
