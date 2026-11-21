# 0064 — Decision records are repository-only

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

The decision records explain trade-offs, rejected options and security reasoning.
Publishing them on the instance's documentation site would be a permanent public
record of internals, updated only by releases.

## Decision

`docs/contributor/decisions/` is not rendered by the docs site. The ADRs exist for people
reading and changing the code.

## Consequences

- The documentation site stays task-shaped: install, configure, operate.
- The reasoning is still published — in the repository, where it belongs and where
  it can be read alongside the diff that implemented it.
- Nothing in the docs site links to `decisions/`.
