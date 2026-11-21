# 0011 — A merge is a commit Korrekt pushes

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute's `UpdateRefs` does not run `pre_receive`; its documentation says the
caller is the application. Moving a ref over the API to "merge" therefore skips
branch protection, review gates and every policy rule in the hook. Enroute also
creates no merge commits.

## Decision

A merge is a commit Korrekt constructs and delivers so that `pre_receive` runs.
There is no fast path that moves a ref to land a change.

## Consequences

- Merge is the slow path — build the commit, deliver it, wait for hooks — and
  that is the point.
- `UpdateRefs` remains for branch deletion, tag creation and temporary refs, and
  is never the operation that lands a change.
- Any future "fast merge" is a policy hole by construction and requires a new
  decision.
