# 0001 — Git is served over HTTPS only

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute serves Git smart HTTP. It has no SSH transport and no plans for one.
Clients can still be configured for `https://` remotes with a token, and every
editor integration and `gh` speak it.

## Decision

Git is served over HTTPS only. There is no SSH listener, no `git@host:` remote,
and no forwarding shim that pretends otherwise.

## Consequences

- TLS terminates at the proxy in front of the app; the app never speaks plain
  HTTP off-host.
- Authentication is an HTTP token or session, not an SSH key. Key management
  does not exist as a feature, and therefore cannot be misconfigured.
- Scripts and CI that assume `git@` are configured for `https://` instead. This
  is a divergence and is listed as one in [the roadmap](../roadmap.md).
