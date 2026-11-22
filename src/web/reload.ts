import { streamSSE } from "hono/streaming";
import type { Context } from "hono";

/**
 * The development hot reload (0066). A development stack has to show the code that is on
 * disk, and it has to show it *in the tab that is already open* — a server that has picked
 * up an edit still leaves yesterday's page on the screen, which reads as "my change did
 * nothing" and sends someone hunting through caches.
 *
 * The server is the only judge of what is current: it publishes a build stamp whenever the
 * tree changes, and the page compares that stamp with the one it was rendered from. A tab
 * opened before a change reloads itself; a tab opened after it does nothing.
 *
 * Development only. `KORREKT_LIVE_RELOAD=1` is set by `compose.yaml` and nowhere else; with
 * the flag off the route does not exist and no script is rendered.
 */
const listeners = new Set<(build: string) => void>();

export function publishReload(build: string): void {
  for (const listener of listeners) {
    try {
      listener(build);
    } catch {
      // A dropped stream is a closed tab, not an error worth failing a write over.
    }
  }
}

/** One long-lived event stream per open tab. */
export function liveReloadRoute(build: () => string) {
  return (c: Context) =>
    streamSSE(c, async (stream) => {
      let settle = () => {};
      const finished = new Promise<void>((resolve) => {
        settle = resolve;
      });

      // A failed write means the tab is gone; tearing down on the write itself is what
      // stops a closed tab from leaving a listener and an interval behind.
      const listener = (next: string) => {
        stream.writeSSE({ event: "build", data: next }).catch(() => stop());
      };
      // The interval keeps the response from being buffered by a proxy that waits for the
      // first body byte, and tells the client the connection is still real.
      const keepAlive = setInterval(() => {
        stream.writeSSE({ event: "ping", data: String(Date.now()) }).catch(() => stop());
      }, 15_000);

      function stop() {
        clearInterval(keepAlive);
        listeners.delete(listener);
        settle();
      }

      listeners.add(listener);
      stream.onAbort(stop);

      // What the server is serving right now. A page rendered from an older stamp reloads
      // on this first event, which is what catches a tab that was already open.
      await stream.writeSSE({ event: "build", data: build() }).catch(stop);

      await finished;
      stop();
    });
}

/**
 * The client half. It reads the stamp the page was rendered with from the meta tag the
 * shell already carries, so there is no second source of truth about "current".
 */
export const LIVE_RELOAD_SCRIPT = `
(function () {
  var meta = document.querySelector('meta[name="korrekt-build"]');
  if (!meta || typeof EventSource !== "function") return;
  var mine = meta.getAttribute("content");
  var source = new EventSource("/dev/reload");
  source.addEventListener("build", function (event) {
    var theirs = event.data;
    if (!theirs || theirs === mine) return;
    // A reload loop is worse than a stale page, and a stamp that flickers (a save made
    // while the tree is being written) could otherwise chase itself. One reload per couple
    // of seconds, then the tab waits for the next real change.
    var last = Number(sessionStorage.getItem("korrekt-reload-at") || 0);
    if (Date.now() - last < 2000) return;
    sessionStorage.setItem("korrekt-reload-at", String(Date.now()));
    source.close();
    window.location.reload();
  });
})();
`;
