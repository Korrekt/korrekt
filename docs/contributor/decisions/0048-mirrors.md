# 0048 — Mirrors work in both directions

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute provides `PushToRemote` and `FetchFromRemote`, so mirroring in either
direction is available at the substrate; Korrekt holds no repository, runs no
`git push` and handles no packfile. The earlier design allowed pull only, which was
caution rather than a constraint.

## Decision

- **Pull mirrors** fetch on demand or on a schedule. Because `FetchFromRemote`
  lands refs without running hooks, policy is checked before the fetch.
- **Push mirrors** send an explicit ref list, store the remote credential
  encrypted, and default to **no force**: a remote holding commits we do not have
  refuses rather than being overwritten.
- Nothing about a remote is stored by Enroute; the relationship is Korrekt's.

## Consequences

- "Master on Korrekt, mirror to GitHub" is a supported deployment.
- The remote credential is a write credential to somebody else's server, and is
  treated as one of the most sensitive values in the deployment.
- A mirror that needs force is an explicit per-mirror setting, visible in the UI.
