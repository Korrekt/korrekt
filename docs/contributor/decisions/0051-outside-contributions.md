# 0051 — Outside contributions are a per-repository switch

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

An internal repository should not accept proposal branches from every account on the
instance; an open-source one should. This cannot be a single global default.

## Decision

Each repository has a switch for accepting outside contributions. It controls
whether people with read but no write may create proposal branches.

## Consequences

- Turning it off does not delete existing proposal branches; it stops new ones.
- The switch is part of the repository's settings and is audited when changed.
- The default and the eligibility rule are settled in
  [0052](0052-contribution-default.md).
