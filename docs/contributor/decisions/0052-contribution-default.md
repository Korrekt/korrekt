# 0052 — Contributions are on by default, for readers

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enabling contributions is what an open repository wants and what a closed one
forgets to enable. Anonymous push is impossible by construction: a proposal branch
needs an owner to live under.

## Decision

Outside contribution is **on by default** and configurable per repository. A
contributor must hold **read** on the repository and be signed in.

## Consequences

- An account is the abuse boundary: rate limits, quotas and deactivation all apply
  to a person.
- A private repository's read set is the people it was granted to, so "on" is not
  an invitation to strangers there.
- Anonymous push does not exist, so there is no anonymous abuse to rate-limit.
