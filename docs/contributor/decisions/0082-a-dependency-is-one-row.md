# 0082 — A dependency is one row with both ends on it

- **Status:** Accepted; the same-repository clause is lifted by [0110](./0110-a-relation-names-both-repositories.md)
- **Date:** 2026-11-25

## Context

Forgejo (1.22+) and GitHub both let one issue say it cannot proceed until another is done,
and both draw the reverse on the blocker. Nothing in Korrekt recorded the relation, so a
triage console could not see the queue order behind an issue.

Two shapes were possible: a list of blockers on the blocked issue, or a row holding both
ends. A list answers "what blocks this" cheaply and "what does this block" only by scanning
every issue in the repository — which is the scan 0071 and 0023 exist to avoid.

## Decision

One row per relation: `{blockedNumber, blockingNumber, createdBy, createdAt}`, with the id
naming both ends, so adding the same dependency twice is the same row. Both directions are
a filter over that collection.

- REST is GitHub's shape: `GET/POST/DELETE /repos/{owner}/{repo}/issues/{n}/dependencies/blocked_by`
  and `GET …/dependencies/blocking`, plus `GET …/dependencies` for the pane, which draws
  both lists from one read. A blocker is named by `issue_id` (GitHub's numeric id) or by
  `number`, because a person has the number in front of them.
- Same repository only, as first written. [0110](./0110-a-relation-names-both-repositories.md)
  lifted that: a relation names both repositories and needs read on the far end, not write.
- An issue may not depend on itself, and a blocker that does not exist is refused by
  number.
- Every change is audited (`issue.dependency`) in the same write as the row.
- The issue pane draws **Blocked by** and **Blocking**, with add and remove beside the list
  they change; both sides of a relation therefore change together.

## Consequences

- No migration: the relation is a new kind in the store's generic records table.
- A blocked issue does not block a merge; dependencies order work, they are not a review
  requirement. If a merge gate ever wants them, it is a separate decision.
- Deleting an issue leaves the rows that name it. They cannot be drawn (the number no
  longer resolves) and they go when the other end is edited; cleaning up would need a
  cascade nothing else in this store has.
