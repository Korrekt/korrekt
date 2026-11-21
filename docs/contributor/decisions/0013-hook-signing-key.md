# 0013 — The hook signing key's source

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Hooks are signed by Enroute and verified by Korrekt. In development Enroute
generates a key pair into its volume on first run. In production the key is
the deployment's secret, not something another container invents.

## Decision

Development reads the public key from Enroute's data volume. Production takes an
operator-supplied secret and **fails closed** when it is absent — the process
refuses to start rather than running with hooks it cannot verify.

## Consequences

- Local setup needs no manual key handling.
- A production instance cannot be started with verification silently disabled.
- Fetching the key from Enroute's API at runtime is rejected: whoever controls
  that endpoint could then swap the key we trust.
