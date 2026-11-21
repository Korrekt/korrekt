# 0010 — A push never creates a repository

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

With no `authorize` hook, Enroute treats the URL path minus `.git` as the
repository key, so the first push creates the repository. On a permissioned
product that means anyone who can reach the Git listener can mint repositories.

## Decision

`authorize` answers `DENIAL_NOT_FOUND` for any key Korrekt does not know.
Repository creation is an explicit operation that calls Enroute's
`CreateRepository` after the registry write.

## Consequences

- An unknown remote fails at fetch time with a clear denial, rather than
  silently succeeding and creating state.
- Repository creation is auditable, because it is one request with one actor.
- The alternative — auto-create gated on a claim — remains technically possible
  and is deliberately not the default.
