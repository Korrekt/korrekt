# 0033 — One rule set per repository

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

GitHub attaches required reviews to branch protection rules, so every branch can
differ. That is precise, and it means every branch must be configured before it is
protected.

## Decision

A repository has one rule set, applied to every protected branch. Per-branch
overrides may be added later as an additive change.

## Consequences

- Path patterns provide per-directory control; branches do not differ.
- Adding a protected branch inherits the review policy immediately.
- If a deployment needs `release/*` to require fewer approvals, that is a new
  decision, not a hidden setting.
