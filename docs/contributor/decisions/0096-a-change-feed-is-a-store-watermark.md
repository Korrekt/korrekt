# 0096 — A change feed is a store watermark

- **Status:** Accepted
- **Date:** 2026-11-26

## Context

The roadmap's tracker class lists live updates: another writer's change appears without
a reload. Kaneo, Linear and Plane all show it, and a reader who has to press reload to
see a reply made thirty seconds ago reads the page as old.

The obvious implementation is a bus — an in-process `EventEmitter`, Redis, or a message
topic that writers publish to and tabs subscribe to. Korrekt may run as any number of
disposable replicas and no replica may hold unique state ([0012](./0012-no-replica-holds-unique-state.md)).
A subscription list is state: the tab is connected to _one_ replica, and a write that
lands on another replica either never reaches that listener or needs a second system to
carry it. That second system would be a new dependency, a new failure mode, and a second
source of truth about what changed.

The store already is the one thing every replica shares and every write passes through
([0007](./0007-persistence-is-rqlite.md)). So the feed asks the store.

## Decision

- **The feed is a watermark, derived from the store.** For the issue console it is the
  repository's issue count and the newest issue `updatedAt`: two queries over `records`
  (a count and one descending page of one row, both served by `records_by_scope`) that no
  replica has to remember. A record
  edited, closed, relabelled, reassigned or commented on moves that timestamp — a comment
  moves its issue's — and a delete cannot, which is what the count is for.
- **Authorization is the API's, once per connection.** The stream opens with one
  `/repos/:owner/:repo` read through the web tier's own API, so the answer to "may this
  caller watch this repository" is the one every other route gets. The revision itself is
  not read through the API: every API call is charged to the reader's rate budget (0069),
  and a signed-out reader of a public repository has sixty an hour, which a five-second
  poll would spend in five minutes — breaking the page the feed exists to keep current.
  The store read is two queries, touches no content, and spends no budget.
- **The page carries the watermark it was drawn from**, in data attributes on the console,
  and one event stream per open tab (`GET /:owner/:repo/issues/live`, server-sent events)
  sends the one being served. They differ, the tab is stale. This is
  [0066](./0066-the-development-loop-is-the-tab-you-are-looking-at.md)'s shape with a
  store fact instead of a build stamp.
- **The interval is five seconds**, with a fifteen-second keep-alive and a one-hour cap on
  one connection. A poll is two indexed reads; ten open tabs cost twenty small reads every
  five seconds, which is less than one page view. The keep-alive stops a proxy buffering
  the stream and tells the client the connection is real; the cap makes the browser
  reconnect, which re-runs the access check, and bounds a connection whose end was missed.
- **A draft never loses to a refresh.** With unsaved text in any field on the page the
  feed raises a notice and a button instead of reloading; with none it reloads once, and
  at most once per ten seconds, because a reload loop is worse than a stale page.
- **Failure is quiet.** A read that failed moved nothing and says nothing; a closed tab
  ends the poll on its abort; a stream the caller may not open is a 404 for a repository
  they cannot read and a 503 for one that could not be checked, which EventSource retries.
  No feed failure renders an error page, and a page that could not read a watermark simply
  renders without a feed.

## Consequences

- Every replica answers the feed from the store, so a write on one replica reaches a tab
  on another with no relay, no subscription, and nothing to lose on restart.
- What is not promised: no per-record diffing (the feed says "something changed", not
  what), no presence or typing indicators, no WebSocket, no history for a client that
  missed events — a reconnecting tab learns the current watermark and is correct again.
- What the watermark cannot see: a reaction or a dependency edge moves neither the count
  nor the timestamp, so those appear on the next page load; a write landing in the same
  second as the newest record, on a different record, moves neither half. Both are stated
  here rather than papered over.
- A slow reader sees a notice arrive late, never a document patched under their cursor:
  the feed never rewrites the page in place.
- The feed is per console, not per product. The issue console has it; pulls, boards and
  the code pages do not, and each adds its own watermark when it needs one.
- This is the one place the web tier reads a record collection directly. It is a
  revision, not content, and only after the API has answered who is asking; a second
  endpoint under `/api/v3` would have been a GitHub shape this forge does not have, and a
  per-poll API call would have been several hundred times the rate cost for one fact.
