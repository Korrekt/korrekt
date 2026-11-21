# 0039 — One access evaluator, explicit membership sources

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Access is asked about in REST, GraphQL, the web layer and the `authorize` hook. Two
implementations of one rule drift, and a hook that disagrees with the API either
denies a push the UI allowed or permits one it should not.

## Decision

`src/policy/access.ts` answers every access question. A group records its
membership source: `korrekt` (the stored roster is the truth) or `idp` (an OIDC
group feeds it). Team grants are additive only.

## Consequences

- Removing someone from a group takes effect on their next request, not when a
  token expires.
- A roster write on an IdP-managed group answers 409 with the reason, rather than
  doing nothing.
- The last administrator cannot be removed; a group nobody can administer is a
  trap rather than a control.
