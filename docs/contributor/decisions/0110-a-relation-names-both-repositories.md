# 0110 — A relation names both repositories

- **Status:** Accepted
- **Date:** 2026-11-28
- **Lifts:** the "same repository only" clause of [0082](./0082-a-dependency-is-one-row.md)
  and [0093](./0093-a-subtask-is-a-normal-issue.md)

## Context

Both relation decisions refused a cross-repository edge for one reason: "it would need write
in the other repository, which this route does not hold". The owner wants the case they were
refused for — a release issue in one repository waiting on a defect in another, and a subtask
that lives with the code it concerns rather than with the board that tracks it.

The reason given was also narrower than it looked. Access is resolved once per request into a
plain `Access` value, so `canRead(access, "other/repo", meta)` is a field read plus one
repository record, not a second permission walk. What a route does not hold is the _other
repository's_ metadata — which is one read, not a redesign.

The obstacle that is real is the store. A relation is one row with both ends on it (0082), and
that row cannot sit in either repository's records: the blocked issue's repository answers
"blocked by" and the blocker's repository answers "blocking", and a row kept in one of them
leaves the other side scanning every repository it can see. 0023 and 0071 refuse that scan.

## Decision

**A relation names each end by `(repository key, number)` and lives in one table that belongs
to neither repository.**

- Two kinds, one row shape: `blocks` (0082) and `subtask` (0093). The row reads
  `from <kind> to` — `from` blocks `to`, or `from` is the parent of `to`.
- The table is indexed on both ends, so "what does this wait on", "what waits on this", "what
  are the children of this" and "who is the parent of this" are four lookups and no scans.
- **Read on both ends is what a relation needs.** A relation is a cross-reference, not an edit
  of the far record: naming an issue you can read does not change it. Write on the near end is
  still required, because that is the route's repository and the issue whose pane is changing.
- **Either end may withdraw the row**, with write on its own side: each side stops naming the
  other, and neither side can be held in a relation it does not want.
- **A relation is drawn only where both ends can be read.** Without read on the far end the
  row is not drawn at all — no title, no state, not even the number. A number is a fact about
  a repository the reader cannot see, and 0090's rule for references is narrower only because
  the reference was already in text the reader could read.
- The far end is named the way a person writes it: `owner/name#12`. GitHub addresses a
  blocker by its global `issue_id`, which Korrekt cannot reverse without a scan, so a
  same-repository row keeps accepting `issue_id` and a cross-repository one is named in full.
  This is a divergence, recorded here rather than discovered by a client.
- Nothing cascades, as with 0082: a deleted issue leaves rows naming it, and those rows are
  not drawn because an end that does not resolve is not a relation.

## Consequences

- The scan is gone from the design rather than hidden: every direction is an index lookup
  against one table, which is why the table is global and purpose-built instead of a
  repository-scoped record.
- A subtask may now live in another repository, and the parent still refuses a parent of its
  own (0093's one-level rule) across repositories as within one.
- A stranger can make their issue point at yours, and it will show on your issue. That is the
  accepted cost of "read on both ends": the row is visible, attributable, and the owner of
  either side may remove it.
- Transferring an issue to another repository is a separate decision: it renumbers a record
  and moves its conversation, which this record deliberately does not touch.
