# 0036 — The floor shares the same approvals

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

If the floor were a separate pool, "two people must always approve" would mean
two approvals _in addition to_ every path requirement, which nobody intends.

## Decision

The floor counts distinct approvals across the pull request. An approval that
satisfies a path requirement also counts toward the floor.

## Consequences

- "Two approvals minimum" plus "one backend, one lead" is satisfied by exactly
  those two people.
- The floor cannot be satisfied by the same person twice, because it counts
  distinct approvers.
- The merge box shows both the pool and each requirement, so the relationship is
  visible rather than inferred.
