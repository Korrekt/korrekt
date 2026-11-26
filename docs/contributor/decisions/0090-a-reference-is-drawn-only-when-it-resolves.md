# 0090 — A reference is drawn only when the viewer may read it

- **Status:** Accepted (supersedes the cross-repository clause of
  [0071](0071-linked-is-recorded-not-scanned.md))
- **Date:** 2026-11-26

## Context

[0071](0071-linked-is-recorded-not-scanned.md) records a reference when the text is
written, in the same transaction, so the record pane reads an index instead of scanning
bodies. That part stands.

Its read rule did not. A reference written as `other/repo#9` was answered as a name with no
title and no state, and the console drew it beside a local `#42`. A reference is only useful
if the reader can open what it names. The owner rejected the name-only row on 2026-11-25
and named the rule on 2026-11-26: if the viewer may read the target, it is a link with its
title; if not, it does not exist.

## Decision

- **Recording is unchanged.** A reference is still parsed from the body or comment when it
  is written and stored in `issue_links`, including `owner/repo#42`. The index is a fact
  about the text; dropping the row on write would make an edit necessary before any future
  reader could see it, and the parser already knows the scope.
- **Resolution is per viewer.** `GET /repos/:owner/:repo/issues/:number/links` resolves a
  cross-repository target only when the caller may read the target repository, using the
  same access evaluator every route uses (`canRead`, 0039/0073). A resolved target is
  answered with its `kind`, `title` and `state`. A target in a repository the caller may
  not read is **not answered at all** — no name, no null metadata, no row. A target that no
  longer exists is dropped by the same read.
- **The pane draws every row it is given.** The endpoint has already applied access, so the
  console does not repeat the check. A local row opens this repository's console; a
  cross-repository row opens the target repository's console. A row without a resolved
  `kind` is not drawable and is dropped defensively.
- **No backfill.** The rows are written with new text; old development data stays as 0071
  left it.

## Consequences

- The Linked row behaves like GitHub's sidebar: a cross-repository reference is shown with
  its title when the viewer may read it, and is indistinguishable from text that was never
  written when they may not.
- The endpoint does one indexed batch read per distinct target repository the viewer may
  read, not one round trip per reference; the store's `resolveLinks` answers a number batch.
  A body is capped at fifty references, so the fan-out is bounded.
- An absent row means "nothing here to open", not "the text made no references". A
  reference to a repository the viewer cannot read is deliberately in that category.
- The row draws the target's state with the framework's pill, always, open included; a
  draft pull says Draft rather than Open. The colour is the fact, and a missing word must
  not be the only signal that a record is open.
- A reference is still not a notification and not a timeline entry; 0071's consequence
  about the target's thread stands.
- The mock draws both cases: one cross-repository reference the viewer may read, and one
  the body names that is not drawn.
