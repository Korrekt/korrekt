# 0028 — Matching rules stack

- **Status:** Accepted (replaces most-specific-wins)
- **Date:** 2026-11-21

## Context

Two models were considered: the most specific matching path wins, or everything
matching applies. Most-specific-wins forces a narrow rule to restate its parent's
requirements (a change to `tofu/backend/firewall/` would lose backend's rules),
and leaves no place for a repository-wide minimum.

## Decision

Every matching rule applies. Excluding a path from a broader rule is expressed by
the rule's own mode, not by a separate exclusion grammar.

## Consequences

- A narrow path inherits its parents' requirements, and adds its own.
- Placeholder: the three concepts (floor, fallback, path rules) are settled in
  [0034](0034-rule-evaluation.md); this decision fixes stacking as the model.
- Reading a policy means reading the rules that match a path, not finding the
  single winner.
