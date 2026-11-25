# 0089 — A reaction is a chip with its count

- **Status:** Accepted (supersedes clause 6 of [0081](0081-reactions-are-records.md))
- **Date:** 2026-11-26

## Context

[0081](0081-reactions-are-records.md) made a reaction a record and had the console draw
counts as pills for the contents somebody had already chosen, plus one menu for the
reader's own. On a record nobody had reacted to, that was a single bare emoji under the
text: it read as something the author had typed rather than as a control, and seven of
the eight contents were invisible until the menu was opened.

## Decision

One chip per content, in GitHub's eight names, each showing its count — zero included —
and each a control that adds or removes the reader's own reaction. A signed-out reader
sees the same row with the same counts and nothing to press.

The vocabulary does not grow. `confused` (😕) is the closest GitHub name to a question
mark, and a ninth content would make the REST and GraphQL surfaces accept something
GitHub's clients never send.

## Consequences

- The row is wider than two pills and a smiley. It wraps, and a record nobody has
  reacted to still spends one line on eight zeros; that is the price of making the
  vocabulary visible.
- The counts are still the subject's own summary. The pane does not know whether the
  reader has reacted, so a chip cannot draw a pressed state until the summary carries it.
- Comments keep counts only, as 0081 said; adding a reaction to one from the pane is
  still a later card.
