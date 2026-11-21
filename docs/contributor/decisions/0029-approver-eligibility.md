# 0029 — Any user or team may be an approver

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

GitHub requires code owners to hold write access. That excludes exactly the
reviewers whose approval matters most on some changes — security and legal
reviewers, who should approve without being able to merge.

## Decision

A requirement may name any user or team, regardless of repository role. Holding
the ability to approve never confers the ability to merge.

## Consequences

- A rule naming someone who cannot see the repository is unsatisfiable; saving
  such a rule is refused, or surfaced as a broken requirement, never silently
  auto-approved as GitLab does.
- Approval and write access are separate grants, which is what makes separation
  of duties expressible.
