# 0084 — A feed is a view of the records, not a second history

- **Status:** Accepted
- **Date:** 2026-11-25

## Context

`/feeds` advertised five Atom URLs and served none of them. A forge that tells a client a
feed exists and then answers 404 is worse than one that offers none: a feed reader cannot
tell the difference between "no activity" and "this was never built".

GitHub's feeds are built on a private event stream — follows, stars, pushes, comments,
releases, all as events. Korrekt has no such table, and adding one to serve a feed would
create a second history that can drift from the records it describes, with its own write
path on every mutation and its own failure mode.

## Decision

A feed entry is a **record the store already holds**, newest first by `updatedAt`:

- **Repository feed** — `GET /feeds/repos/{owner}/{repo}`: issues, pulls and published
  releases. A draft release is not public activity and is never listed.
- **Person feed** — `GET /feeds/users/{login}`: that login's own records in public
  repositories, so it is readable without a credential.
- **Timeline** — `GET /feeds/timeline`: everything in every repository the reader can
  read. Needs a credential and answers 401 without one.
- **The reader's own** — `GET /feeds/current_user`, `/current_user_public`,
  `/current_user_actor`. The public variant is the same records restricted to public
  repositories, because a feed URL is easy to share by mistake. The actor feed answers the
  same as `current_user`: this store has one collection of records and no follow graph, so
  a second answer would be invented.
- **`/feeds`** advertises exactly those URLs. Capabilities this deployment does not have
  stay `""` or `[]`, which is GitHub's own spelling for an absent feed.

A feed is capped at 50 entries, scans the newest 200 records per collection in at most 100
repositories, and says so in the code rather than growing without bound.

Every record value is escaped by the Atom writer; a title is user text.

## Consequences

- There is no commit feed. `git log` is the commit feed, and a forge inventing commits as
  events would duplicate Git with less fidelity.
- No follow graph means the timeline is "all repositories I can read", not "people I
  follow". The published documentation says that.
- A feed is read per request, with no cache beyond `no-cache`: the numbers in
  [performance.md](../performance.md) apply to it as they apply to any list.
- Private feeds are reachable with a session cookie or a bearer token on the API host;
  a standalone feed reader that can do neither will see 401, and the documentation says so
  rather than implying otherwise.
