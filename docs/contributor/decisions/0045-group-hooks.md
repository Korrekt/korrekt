# 0045 — Group hooks are repository hooks fanned out by owner

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

An organisation with forty repositories should not need forty identical webhook
entries, and the forty copies drift.

## Decision

A group hook is a repository hook whose owner is the organisation: it applies to
every repository the organisation owns, and deliveries are recorded per repository.

## Consequences

- Adding a repository to an organisation automatically receives the org's hooks.
- Delivery records are per repository, so "this one repo's webhook is failing" is
  answerable.
- The signing secret belongs to the group hook; rotating it rotates for all of its
  repositories at once.
