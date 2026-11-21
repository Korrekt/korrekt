# 0044 — Korrekt ships its own runner

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A pipeline format with no executor is a specification, not a feature. Runners are
clients: they lease a job, run it, and report results.

## Decision

Korrekt ships a runner. Jobs are leased from the store, workers are disposable, and
a job may run on any machine that can reach the instance. A third-party runner may
implement the same protocol.

## Consequences

- A self-hosted instance can run its own pipelines without a second product.
- Because workers are disposable and stateless, losing one costs the job, not the
  queue: the lease expires and the job is retried.
- The runner is the only component that executes untrusted code, so it is where
  capability limits matter (see [0046](0046-job-capability.md)).
