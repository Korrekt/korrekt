/**
 * The client half of the console's change feed (0096).
 *
 * It compares the watermark the page was rendered from — carried as a data attribute,
 * the same idea as 0066's build stamp — with the one being served. A difference means
 * another writer's change is on the server and not in this document.
 *
 * The one thing a refresh must never do is throw away typing: a reply being drafted is
 * not on the server, so the reader's only copy of it is the field. With a draft anywhere
 * on the page the feed offers a button instead of reloading, and with none it reloads
 * once, because "appears without a reload" means the page, not the button.
 *
 * Nothing here handles `error`: EventSource reconnects on its own, and a network that
 * cannot hold the stream is not a page-level failure.
 *
 * A hidden tab lets the stream go (0109). An open stream holds one of the browser's six
 * connections per origin whether or not anyone is looking at it, and several tabs of the
 * console then leave nothing for the next page's stylesheet. Coming back connects again,
 * and the first event on a new stream is the watermark being served now — so a change that
 * landed while the tab was away is still noticed.
 */
export const LIVE_CONSOLE_SCRIPT = `
(function () {
  var root = document.querySelector("[data-live-href]");
  if (!root || typeof EventSource !== "function") return;
  var mine = root.getAttribute("data-live-at") || "";
  var notice = root.querySelector("[data-live-notice]");
  var href = root.getAttribute("data-live-href");
  var source = null;

  function connect() {
    if (source || document.hidden) return;
    source = new EventSource(href);
    source.addEventListener("live", arrived);
  }

  function disconnect() {
    if (!source) return;
    source.close();
    source = null;
  }

  // A field with anything in it is a draft. Hidden inputs are forms' own state (a CSRF
  // token), not the reader's work, and a search box only counts once typed in.
  function draft() {
    var fields = document.querySelectorAll("textarea, input, [contenteditable]");
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i];
      var type = (field.getAttribute("type") || "text").toLowerCase();
      if (/^(hidden|checkbox|radio|button|submit|reset|file|range|color)$/.test(type)) continue;
      if (field.isContentEditable) {
        if ((field.textContent || "").trim() !== "") return true;
      } else if (field.value !== "") {
        return true;
      }
    }
    return false;
  }

  function offer() {
    if (notice) notice.removeAttribute("hidden");
  }

  function reload() {
    try {
      sessionStorage.setItem("korrekt-live-at", String(Date.now()));
    } catch (e) {
      // A browser that refuses storage still gets the reload; it only loses the guard.
    }
    disconnect();
    window.location.reload();
  }

  function arrived(event) {
    if (!event.data || event.data === mine) return;
    if (notice && !notice.hasAttribute("hidden")) return;
    if (draft()) return offer();
    // One reload per ten seconds. A page drawn a moment before a write would otherwise
    // chase its own tail, and a reload loop is worse than a page asking to be refreshed.
    var last = 0;
    try {
      last = Number(sessionStorage.getItem("korrekt-live-at") || 0);
    } catch (e) {}
    if (Date.now() - last < 10000) return offer();
    reload();
  }

  if (notice) {
    var button = notice.querySelector("[data-live-reload]");
    if (button) button.addEventListener("click", reload);
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) disconnect(); else connect();
  });
  connect();
})();
`;
