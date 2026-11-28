# 0109 — A tab holds one connection, not one per feed

- **Status:** Accepted
- **Date:** 2026-11-28
- **Amends:** [0066](./0066-development-loop.md) (the development loop reloads over a poll,
  not a stream)

## Context

Every page in a development stack carried an `EventSource` to `/dev/reload`, and every
console page carried a second one to its repository's feed. Both are long-lived by design:
they end with the tab.

A browser gives an origin **six** connections over HTTP/1.1, and an open stream is one of
them whether or not anyone is looking at it. Three tabs of the console therefore left
nothing at all, and the next page's stylesheet — queued behind streams that never finish —
read as a site that takes minutes to load. Measured: the page polls in milliseconds, yet a
request queued behind six open streams had not started after four seconds.

Transports were not the problem. The count was.

## Decision

**A tab holds at most one connection that never finishes, and only while it is visible.**

- The development hot reload (0066) polls. The server serves the build stamp at
  `/dev/build`; the script asks every 1.5 s, and only while `document.hidden` is false.
  A hidden tab asks nothing, and coming back asks immediately, so pausing skips nothing.
- The console's change feed (0096) still streams, because it is the product and a poll
  would put a store read behind every open console. It closes on `visibilitychange` to
  hidden and opens a new one on the way back; the first event on a new stream is the
  watermark being served now, so a change that landed while the tab was away is still
  noticed.

## Rejected alternatives

- **HTTP/2, which multiplies connections.** It is the real answer for a deployment and the
  wrong one for the development stack: browsers only speak h2 over TLS, so this trades a
  slow page for a certificate authority every developer has to trust before their first
  page load.
- **`h2c`, HTTP/2 without TLS.** Chrome does not use it. Writing it into the proxy would
  describe something no client does.
- **One stream per origin, shared across tabs** through a `SharedWorker` or an elected
  leader. It keeps the stream and adds a second lifetime to reason about, in the two
  places where a missed event is invisible. Closing what nobody is watching is smaller and
  has no failure mode of its own.
- **Raising the limit.** It is the browser's, not ours; nothing a server sends changes it.

## Consequences

- A page load costs one 12-byte request every 1.5 s in development, and nothing when the
  tab is out of sight.
- A change made while a console tab is hidden is seen when the tab is shown, not before.
  The reader is not looking, so nothing is lost but the seconds.
- The count is now a rule to keep: adding a third long-lived stream to a page puts the
  budget one tab closer to zero. A page that needs one more must close something first.
