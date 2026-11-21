# 0058 — Enroute is a pinned dependency, updated deliberately

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute is the storage layer and the Git server. Patching it locally means owning a
fork of the component whose storage format matters most; vendoring it means
maintaining it.

## Decision

Enroute is a dependency pinned to an exact tag in `compose.yaml`, never `latest`.
No patches, no fork, no vendoring. A new release is adopted manually as part of
development when someone sees it and decides to move, and the vendored protos move
with it.

## Consequences

- Upgrades are deliberate, reviewable and reversible, and the previous tag is in
  git history.
- A missing feature is worked around in Korrekt or fixed upstream; it is never
  carried as a local patch.
- A version skew between the container and `proto/` is a protocol error, so they
  are bumped together.
