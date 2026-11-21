# 0047 — Korrekt is an OIDC identity provider for jobs

- **Status:** Accepted (build provenance deferred)
- **Date:** 2026-11-21

## Context

CI jobs need to authenticate to Vault, cloud providers and other services. The
alternative to OIDC is a long-lived secret per service, stored somewhere and
rotated by hand.

## Decision

Korrekt publishes OIDC discovery and a JWKS endpoint and mints per-job tokens with
a job-chosen audience and the claims a policy can bind to: repository, ref,
`ref_protected`, commit, environment and job identity.

**Build provenance attestations are deferred.** They are addable later, and nothing
in the design depends on them.

## Consequences

- A cloud role can be bound to "protected refs of this repository only" without any
  stored secret.
- The signing key is part of the deployment's secrets and rotates like any other.
- Anyone who can read the JWKS can verify a token offline, which is the point.
