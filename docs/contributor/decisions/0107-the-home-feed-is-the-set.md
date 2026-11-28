# 0107 — The home feed's revision is the set of the reader's repositories

- **Status:** Accepted
- **Date:** 2026-11-28
- **Related:** [0096](./0096-a-change-feed-is-a-store-watermark.md) (the feed),
  [0098](./0098-the-feed-is-the-repositorys.md) (one revision per repository),
  [0106](./0106-home-is-a-radar.md) (home)

## Context

[0096](./0096-a-change-feed-is-a-store-watermark.md) gave a page a revision to compare
against its own, and [0098](./0098-the-feed-is-the-repositorys.md) made that revision the
repository's, because a console, a pull console and a board all draw one repository's
records. Home draws records from _every_ repository the reader can see, so there is no
single repository whose revision could stand for the page.

Two answers were possible: a new cross-repository index, or the set of the existing
revisions. The first is a second source of truth about activity, which the store is meant to
be the only one of (0012); the second is the same fact read N times.

## Decision

- **The watermark is the set**: one `repo=count:latest` per repository the reader may see,
  sorted by key and joined. It moves when any member moves and at no other time.
- **The list is read once per connection, not once per poll.** Every API call is charged to
  the reader's rate budget (0069); the stream is re-opened by the browser when it ends, and
  the connection ends after an hour, so access is asked again on the same rhythm the
  repository feed already uses.
- **A read that cannot answer is not a change.** If any repository's revision is
  unavailable the watermark is absent and nothing is sent — a store blip must not reload the
  page in front of somebody who changed nothing. That is 0096's rule, one level up.
- **The page carries the watermark it was drawn from** (`data-live-at`), so the first event
  can say "you are already stale" without a second read, and a page with unsaved text raises
  the notice instead of reloading (0096, unchanged).
- **The feed does not replace the read it guards.** Home still renders `homeEvents` on
  request; the stream only says when that rendering has gone stale.

## Consequences

- The route is not `liveFeedRoute`. That helper splits "answer access once" from "read a fact
  per poll", and home's fact depends on which repositories the reader may see, so the list
  lives in the connection's closure instead of being looked up again five seconds later.
- A reader with a hundred repositories costs a hundred `repositoryRevision` reads per poll,
  in parallel and against the store rather than the API, with no rate budget spent. When that
  becomes the wrong trade, the answer is a cross-repository revision in the store — a
  decision of its own, not a wider read here.
- `bun --watch` recreates the app process on a file save, which drops open streams; a tab
  reconnects by itself, so the only symptom in development is the browser's own retry.
