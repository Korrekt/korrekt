# 0090 — A reference is drawn only when this repository can resolve it

- **Status:** Accepted (supersedes the cross-repository clause of
  [0071](0071-linked-is-recorded-not-scanned.md))
- **Date:** 2026-11-26

## Context

[0071](0071-linked-is-recorded-not-scanned.md) records a reference when the text is
written, in the same transaction, so the record pane reads an index instead of scanning
bodies. That part stands.

Its read rule did not. A reference written as `other/repo#9` was answered as a name with no
title and no state, and the console drew it beside a local `#42`. This repository never read
`other/repo`; the row says only that somebody typed a string, and it sits in a pane whose
other rows are facts the console can open. The owner rejected it on 2026-11-25: a reference
this console cannot resolve must not appear at all, which is what GitHub's own sidebar does
with a record it cannot read.

## Decision

- **Recording is unchanged.** A reference is still parsed from the body or comment when it
  is written and stored in `issue_links`, including `owner/repo#42`. The index is a fact
  about the text; dropping the row on write would make an edit necessary before any future
  reader could see it, and the parser already knows the scope.
- **Drawing requires resolution.** The pane draws a row only when the target is in the
  subject's repository **and** the record still exists. That is the condition the store
  already applies to a deleted target, applied again where a row would become an anchor:
  `repository` must be this repository and `kind` must be present. An unresolvable row draws
  nothing — not a name, not a disabled line, not a note.
- **The read keeps answering what was recorded.**
  `GET /repos/:owner/:repo/issues/:number/links` still answers the cross-repository rows,
  with `kind`, `title` and `state` null. The endpoint is the read of the write-time fact,
  not a resolver; the console is the surface with a drawing rule. A future cross-repository
  resolver can consume the row without a second write.
- **No backfill.** The rows are written with new text; old development data stays as 0071
  left it.

## Consequences

- The console's Linked row shows only references it can open. A body may mention
  `other/repo#9` and draw nothing for it. That is narrower than GitHub, which shows a
  cross-repository reference it can read, and it is the owner's choice between that and a
  name with no facts.
- An absent row now means "nothing this pane can open", not "the text made no references".
  The endpoint still distinguishes the two for any other reader; the component and the mock
  say which claim the pane makes.
- The recorded cross-repository row remains in the store and the endpoint but is invisible in
  the console. It is not a second pane and not a notification; 0071's other consequences
  stand.
- The mock draws the same rule: its issue body names another repository's record, and its
  Linked row does not.
