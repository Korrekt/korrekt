# 0101 — A comment may name a range

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

A line comment named one line. Reviewers routinely need to say "these two guards", "this
whole branch", "the function these twelve lines add" — and a comment pinned to the last line
of a span reads as a comment on that line. GitLab and GitHub both let a comment span a
range; GitHub's shape is `start_line`/`start_side` beside `line`/`side`, with `line` as the
_last_ line of the range.

Two things had to be decided: how a range is stored, and whether the substrate verifies that
the range exists in the diff.

## Decision

- **The same comment, with two more optional fields.** `startLine` and `startSide` join
  `line` and `side` on `ReviewCommentRecord`. A comment without `startLine` is what it
  always was, so every stored comment stays valid and no migration is needed.
- **`line` is the end of the range and `startLine` the beginning, inclusive** — GitHub's
  convention, so a client written for GitHub sends the same body. A `start_line` after its
  `line` is refused (422), and a `start_line` with no `line` too: a range needs both ends,
  and a start with no end is a typo rather than a span.
- **The anchor is drawn as `path:start-end`**, or `path:line` for one line. The comment
  header is where a reader looks for "which lines is this about", and the range is the fact.
- **A reply inherits the thread's anchor, range included.** A thread is one conversation
  about one span; a reply that named a different range would be a second conversation.
- **The substrate does not verify the range against the diff.** The API stores the anchor a
  reviewer supplied, exactly as it stored a single line before: the diff is read from
  Enroute on demand (and at a moving head), so a check at write time would disagree with the
  head the reader sees a minute later, and would need the diff on every post. A range that
  the diff does not contain draws at the edge of its file rather than failing the write —
  the same tolerance GitLab and GitHub show for a comment left behind by a force-push.
- **A review submitted in one call carries ranges too.** `comments: [{path, line,
start_line, side, start_side}]` on the review route accepts the same fields, because a
  review is a shape the API accepts and not a second kind of comment.

## Consequences

- An existing client that sends one line keeps working, and a client that sends a range is
  understood; `gh` reads `start_line`/`start_side` where it asks for them.
- The console's conversation shows the range on the thread's first comment only; the
  replies are inside it.
- Nothing counts ranges: the merge gate counts _threads_ (0102), not the lines they name.
