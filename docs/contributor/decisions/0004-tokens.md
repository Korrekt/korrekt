# 0004 — Access tokens are opaque rows

- **Status:** Accepted (replaces stateless HMAC tokens with `jti`)
- **Date:** 2026-11-21

## Context

A stateless token cannot be revoked without a list, cannot be scoped at a moment
in time, and cannot show its last use. Fine-grained scopes are what people
expect from a forge.

## Decision

Access tokens are random opaque strings. The store holds a hash of the token and
a row with its scopes, expiry, last-used time and revocation state.

- **Fine-grained scopes only**: the repositories a token may touch, and the
  permission level per resource.
- Credential kinds: **personal**, **repository deploy**, **runner**, and
  **organisation-level**.
- Expiry defaults to **90 days**, the maximum is **one year**, and there is no
  "never expires" option.
- The **OAuth device flow** is supported, so `gh auth login --hostname` works.

## Consequences

- Revocation takes effect immediately, because verification reads the row.
- Every authenticated request costs one indexed read on the leader (see
  [0007](0007-persistence-rqlite.md)), which is the price of that immediacy.
- Tokens appear in a list with last use and scopes, and can be revoked
  individually.
