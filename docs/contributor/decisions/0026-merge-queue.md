# 0026 — The merge queue is a leased table

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

An in-process queue works with one writer. With replicas, each would own an
independent queue, so two merges could race on one branch and a restart would
lose pending work.

## Decision

The queue is a table. An entry is claimed under a lease by whichever replica is
free, and policy is revalidated when the lease is taken, not only when the entry
was created.

## Consequences

- Queue state survives a replica dying; an expired lease is reclaimed.
- Serialisation is per branch, expressed in the store rather than in a process.
- The recheck uses the same approval and check gate as the button
  ([0041](0041-checks-gate-merges.md)), so a queue decision cannot disagree with
  a manual one.
