# 0034 — Three kinds of requirement: floor, fallback, path

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Real policies mix three things that a single "rule list" conflates: a minimum for
every change, a rule for paths nothing else covers, and rules that accumulate as
paths get more specific.

## Decision

- **Repository floor** — a count of approvals that applies to every pull request,
  regardless of path.
- **Fallback rule** — applies only when no path rule matches the changed files.
- **Path rules** — every matching rule applies, broad to specific, stacking
  ([0028](0028-stacking.md)). A rule may be marked `optional`, meaning its
  approvers are requested but not required.

A rule may also be marked exclusive for its path, so broader rules do not apply
to it.

## Consequences

- `tofu/backend/firewall/` inherits `tofu/backend/`'s rules and adds its own.
- `factory/` can be governed by three factory approvals and nobody else, by one
  exclusive rule.
- The evaluation produces a list of requirements with satisfied/unmet state, which
  is what every surface displays.
