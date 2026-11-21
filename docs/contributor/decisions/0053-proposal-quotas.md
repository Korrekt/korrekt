# 0053 — Proposal quotas: ten branches, ninety days

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Unbounded ref creation is unbounded storage, and a push that creates a branch needs
some ceiling to be safe against accident and against abuse.

## Decision

A user may hold **10** open proposal branches per repository. A proposal branch with
no push and no open pull request for **90 days** is expired and deleted.

## Consequences

- The quota is counted on open proposals only, so closing one frees a slot
  ([0056](0056-closing-a-proposal.md)).
- Expiry is announced before it happens, and a single push resets the clock.
- Both numbers live in code as constants until a deployment asks for a setting.
