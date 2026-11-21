# 0021 — Organisations and teams are stored records

- **Status:** Accepted (replaces "organisations are claims-only")
- **Date:** 2026-11-21

## Context

Making an organisation exist only while an IdP group exists means no stored
members, no member listings, and `gh` org commands that fail. It also makes the
product unusable without an IdP.

## Decision

Organisations and teams are rows. Membership is edited through the UI and API.
When an OIDC group mapping is configured it is reconciled into those rows, as an
optional feeder rather than an authority.

## Consequences

- There is one authority for membership: the store.
- A group's membership source is explicit — `korrekt` or `idp` — and a roster
  write on an IdP-managed group answers 409 with the reason.
- Member listings exist, so `gh` org and team commands work.
