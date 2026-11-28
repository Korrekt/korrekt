import type { Context } from "hono";

/**
 * The development hot reload (0066, amended by 0109).
 *
 * A development stack has to show the code that is on disk, and it has to show it *in the
 * tab that is already open* — a server that has picked up an edit still leaves yesterday's
 * page on the screen, which reads as "my change did nothing" and sends someone hunting
 * through caches.
 *
 * The server is the only judge of what is current: it publishes a build stamp, and the page
 * compares that stamp with the one it was rendered from.
 *
 * The comparison is a poll, not a stream. A stream is one of the browser's six connections
 * per origin, held for as long as the tab is open, and a page also holds the console's own
 * feed — so a handful of open tabs left nothing for CSS, and every navigation waited
 * minutes for a socket that was never coming back (0109). A poll for twelve bytes costs a
 * millisecond, and a hidden tab does not poll at all.
 *
 * Development only. `KORREKT_LIVE_RELOAD=1` is set by `compose.yaml` and nowhere else; with
 * the flag off the route does not exist and no script is rendered.
 */

/** The stamp the page should reload to, as plain text: the smallest honest answer. */
export function liveReloadRoute(build: () => string) {
  return (c: Context) => {
    c.header("Cache-Control", "no-store");
    return c.text(build());
  };
}

/**
 * The client half. It reads the stamp the page was rendered with from the meta tag the
 * shell already carries, so there is no second source of truth about "current".
 */
export const LIVE_RELOAD_SCRIPT = `
(function () {
  var meta = document.querySelector('meta[name="korrekt-build"]');
  if (!meta || typeof fetch !== "function") return;
  var mine = meta.getAttribute("content");
  var timer = 0;

  function stop() {
    if (timer) clearTimeout(timer);
    timer = 0;
  }

  function schedule() {
    stop();
    timer = setTimeout(check, 1500);
  }

  function check() {
    // A hidden tab has nothing to show and no reason to ask; the visibility handler checks
    // immediately when it comes back, so pausing skips nothing.
    if (document.hidden) return stop();
    fetch("/dev/build", { cache: "no-store" })
      .then(function (answer) { return answer.ok ? answer.text() : ""; })
      .then(function (theirs) {
        if (!theirs || theirs === mine) return schedule();
        // A reload loop is worse than a stale page, and a stamp that flickers (a save made
        // while the tree is being written) could otherwise chase itself. One reload per
        // couple of seconds, then the tab waits for the next real change.
        var last = 0;
        try { last = Number(sessionStorage.getItem("korrekt-reload-at") || 0); } catch (e) {}
        if (Date.now() - last < 2000) return schedule();
        try { sessionStorage.setItem("korrekt-reload-at", String(Date.now())); } catch (e) {}
        window.location.reload();
      })
      .catch(schedule);
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stop(); else check();
  });

  schedule();
})();
`;
