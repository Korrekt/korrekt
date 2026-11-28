# 0066 — The development loop is the tab you are looking at

- **Status:** Accepted; the transport is superseded by [0109](./0109-a-tab-holds-one-connection.md)
- **Date:** 2026-11-22

## Context

`compose.yaml` is the development environment: `docker compose up -d` mounts this
checkout into the app container and runs it under `bun --watch`, so a saved file
restarts the server. That restarts the _process_. The tab in front of you keeps the
document it already has, so the page on screen is the page from before the edit. It
reads as "the change did nothing", and the next hour goes into caches, image tags and
`--build` rather than the work.

A development environment that shows older code than the working tree is not a
development environment. It is a slower way to read yesterday's output.

## Decision

The server is the only judge of what is current, and it tells the page.

`/healthz` carries a build stamp — a hash of `src/**` and `docs/**`, refreshed on a
timer. In development (`KORREKT_LIVE_RELOAD=1`, set by `compose.yaml` and nowhere
else) the same loop publishes every change to open tabs over `/dev/reload`
(server-sent events as first written; [0109](./0109-a-tab-holds-one-connection.md)
replaced that with a poll, because a stream per tab exhausted the browser's connections),
and the shell renders a small script that compares the stamp it was rendered from, in
`<meta name="korrekt-build">`, with the one being served. They differ, the tab reloads
once.

The stamp is read per request. A value captured at boot describes the tree the process
started from, which is the wrong answer to "is this page current" — and, with the
reload wired to it, a mismatch that never resolves is a reload every two seconds.

## Consequences

- Saving a file shows the change in the open tab, on the page you are already on, with
  nothing else to run and no second command to remember.
- One reload per change: the client rate-limits itself through `sessionStorage`, because
  a reload loop is worse than a stale page, and a save made while the tree is being
  written can move the stamp twice.
- Development only. With the flag unset, `/dev/build` does not exist and no script is
  rendered; the build stamp stays, because telling a stale page from a stale build is
  worth knowing in production too.
- The stamp costs a walk of `src` and `docs` every second in development. That is the
  price of the answer being true; production polls every five seconds.
- A file the reload cannot see is a file the stamp cannot see: anything outside
  `src/**` and `docs/**` needs the container restarted, not reloaded.
