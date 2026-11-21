# 0043 — No GitLab API, no `glab`

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Two compatibility surfaces mean two sets of gates, two sets of failure modes, and
two answers to "who merged this". The audience moving off GitLab already has `gh`,
editors and scripts that speak GitHub.

## Decision

`/api/v4`, `glab` and the GitLab pipeline schema are out of scope, permanently.
GitHub compatibility (REST, GraphQL, `gh`) is the product.

## Consequences

- A GitLab-shaped pipeline may still run through a translating client, but nothing
  GitLab-branded is served or promised.
- The roadmap lists this as a divergence rather than hiding it.
- `gh` compatibility is the compatibility budget, spent in one place.
