# 0106 — Home is a radar, and `/` is a redirect

- **Status:** Accepted
- **Date:** 2026-11-28
- **Related:** [0009](./0009-ghes-presentation.md) (presentation), [0096](./0096-a-change-feed-is-a-store-watermark.md)
  (the change feed), [0098](./0098-the-feed-is-the-repositorys.md) (one revision per repository)

## Context

The front page was the repository list. That is a directory, not a home: it says what
exists, never what is happening, and it answers a question a person has already answered by
the time they open their forge. Four other shapes were drawn and rejected — a cross-repo
console (another list), a command line (one input, no context), a queue of one record (needs
snooze state the store does not keep), and a "since you left" delta (a second feed beside the
one that exists).

What survived was a radar: an axis, a lane per repository, a ball per record that appeared.
It is the only one of the five that answers "what is happening" without asking the reader to
decide what to look at first, and the only one where a hundred repositories is still one
screen.

Two smaller questions came with it. Where does the page live, and where does `/` go?

## Decision

- **Home is the radar.** A horizontal axis of time with `now` at the right edge, one lane
  per repository the viewer may read, and a ball for each record that appeared inside the
  window: an issue opened, a pull request opened, a comment, a review. The newest is at the
  edge and every ball is placed by its own timestamp, so the axis _is_ the clock — never the
  newest record's time.
- **Colour names the kind and nothing else**: issue green, pull request purple, comment
  blue, review amber. A record that involves the viewer is **ringed**, not recoloured, so
  identity is a shape and never competes with the palette. Older is dimmer, in three steps.
- **Health is not on the axis.** A check that failed is a state the repository was in during
  a stretch of time, not an event that happened at a moment. It is a ribbon in its own
  column, with its own heading and its own words ("failing 2 h", "passing", "nothing ran"),
  and red appears nowhere else on the page.
- **The window is chosen, not guessed**: 8 h, 24 h, 48 h or 7 d in the URL (`?window=`),
  24 h by default. The right window differs by workplace — a busy fleet wants 8 h, a quiet
  one wants 7 d — so it is a parameter and not a constant.
- **Every mark is a link**: a ball opens its record, a lane opens the repository's issues, an
  axis label reads "from here", a window pill is a page, a health row opens the runs.
- **`/home` is the page; `/` is a redirect.** Where `/` lands is `homeDestination` on the
  account — home, repositories, issues, pulls or groups — because the front door differs by
  person and guessing wrong costs a click every time the site is opened. Absent means home,
  so an account written before this record behaves as the default. A visitor with no account
  is sent to `/repositories`, which needs no session.
- **The repository list moves to `/repositories`**, since it is a place rather than a
  starting point.
- **The navigation loses two doors.** Notifications is the bell in the masthead with an
  unread dot on it; a second door to the same room is how a navigation becomes a maze. Admin
  is an account action and lives in the account menu, between Settings and Sign out.
- **The read is bounded**: the newest 40 records per kind per repository, never a history,
  read in parallel across repositories. A repository outside the window keeps its lane and
  loses its balls — the lane is the map, the balls are what happened on it.

## Consequences

- The page is a projection, not a record: nothing is written by opening it, and two readers
  with different access see different lanes because the repository list is the API's answer.
- `additions`-style honesty applies: an event exists because a record exists. A repository
  with nothing in the window is drawn empty rather than hidden, and a lane is never invented.
- There are no `push` balls. A push is a ref, not a record, and drawing one needs Enroute's
  ref timestamps; the kind is left out rather than faked from a commit's author date.
- The page renders on load and does not stream. The change feed (0096) is per repository and
  a home feed would need a cross-repository revision; that is a second decision, not a
  bigger read.
- `homeDestination` is audited (`profile.home`) and stored on the account, not in a cookie:
  the theme is about the browser, this is about the person's work.
