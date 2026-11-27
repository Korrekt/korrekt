# 0098 — The change feed is the repository's, not one list's

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

[0096](./0096-a-change-feed-is-a-store-watermark.md) delivered the feed for the issue
console and named what it did not cover: pulls, boards and the code pages carried no
watermark. Those are not separate facts. The issue console, the pull console and a board
draw one repository's records, and a reviewer watching a pull and a reader watching a board
are waiting on the same writes. Three feeds over one store would answer the same question
three times, with three chances to disagree about which records matter.

## Decision

- **One revision per repository.** The watermark covers the record kinds a console draws:
  issues, pulls, comments, reviews, review comments and board cards. The SQL store answers
  it in one query over the records table; the JSONL double walks its projection, which is
  already in memory. The kind list lives with the store, not with a page.
- **One route.** `/{owner}/{repo}/live` serves the revision to whichever console opened it.
  The issue console, the pull console and a repository board carry the same
  `data-live-href` and `data-live-at`, and the same comparison: an unchanged revision is
  silence, a moved one reloads once, or raises the notice when a draft is on screen (0096).
- **Why these kinds, and not every record.** A star, a label rename, a protection rule or a
  release is not a change a console draws, and reloading on one is noise a reader learns to
  ignore. A comment, a review and a card are rows of their own, which is why half the
  watermark is a count: an insert or a delete cannot move a maximum.
- **Access is still answered once per connection**, through the API, as 0096 decided. The
  feed itself reads the store and spends no API budget (0069).

## Consequences

- One stream per tab, whichever tracker page it is on, and one place to change what a
  console watches.
- A board reaches the feed at `/{owner}/{repo}/live` like the consoles; the group board
  page (0088) is not covered, because its cards live outside a repository's scope.
- The code pages are not covered by this decision. A blob, a tree or a blame draws Git
  objects from Enroute, not store records; a push writes none of these kinds, and watching
  refs would be a different source, not a wider kind list.
- A write that does not change what the page draws still reloads it if it is one of the
  listed kinds — a comment on a record the reader is not looking at, for example. That is
  the price of one revision for the repository, and the alternative is per-page tracking
  that would drift.
