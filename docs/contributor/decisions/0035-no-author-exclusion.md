# 0035 — Approvals are counted without regard to authorship

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

"Who is the author" is not well defined: the person who opened the pull request,
the person who wrote the commits, the assignee, or the person who pushed last.
Excluding any of them requires picking one, and that choice is wrong for someone.

## Decision

Approvals are counted independently of who opened, committed, pushed or was
assigned. Self-approval counts.

## Consequences

- Separation of duties comes from the floor of approvals and from rules naming
  other teams, not from an author check.
- A person eligible for several requirements still satisfies one per approval
  ([0030](0030-approval-capacity.md)).
- The system makes no claim about who wrote a change; that is the commit's
  business, not the review gate's.
