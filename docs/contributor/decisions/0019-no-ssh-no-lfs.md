# 0019 — No SSH transport, no Git LFS

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute serves Git over smart HTTP only and has no LFS implementation. Both are
substrate facts, not backlog.

## Decision

SSH and Git LFS are permanently out of scope. They are documented as divergences
in the README and the roadmap.

## Consequences

- A workflow that needs `git@` or LFS needs different software; that is a
  routing decision for the operator.
- Reopening either requires a new decision, not a ticket.
- An SSH forwarding shim is rejected: new attack surface, and `git@` would
  behave unlike GitHub's.
