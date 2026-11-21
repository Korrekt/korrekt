# 0017 — Scope: a complete forge, minus named surfaces

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

"A Git host with an API" and "a forge" are different projects. The second is the
goal: repositories, issues, pull requests, reviews, labels, milestones,
notifications, organisations, search, releases, webhooks, CI and administration.

Some GitHub surfaces are better served by other software, and pretending to
implement them would be a permanent distraction.

## Decision

Complete forge parity, excluding by decision:

**wiki · packages and container registry · pages · discussions · gists ·
sponsors · codespaces**

Projects and security scanning stay in scope.

## Consequences

- The excluded list is written down in the README and the roadmap, so absence is
  a decision rather than an unexplained gap.
- Reopening any of them needs a new decision, not a ticket.
- Container registry users are pointed at Harbor, ECR and equivalents.
