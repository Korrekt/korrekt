# 0004 — Access tokens are opaque rows

- **Status:** Superseded for user tokens by [0067](0067-personal-access-tokens.md); the
  scope vocabulary those tokens carry, and its enforcement, is
  [0069](0069-token-scopes-are-enforced-and-budgets-are-real.md). The machine-credential
  half lives in D43 and 0046
- **Date:** 2026-11-21

> Personal access tokens are registry rows again, as this record says they should be
> (0067). The implementation below drifted into signed claims between this decision and
> that one, and 0067 records why the drift was the wrong trade for a PAT. Runner tokens
> and CI job capabilities are the part that stayed signed.

## Context

A stateless token cannot be revoked without a list, cannot be scoped at a moment
in time, and cannot show its last use. Fine-grained scopes are what people
expect from a forge.

## Decision

Access tokens are random opaque strings. The store holds a hash of the token and
a row with its scopes, expiry, last-used time and revocation state.

- **Fine-grained scopes only**: the repositories a token may touch, and the
  permission level per resource. The shipped form is the six GitHub-named scopes in
  [0069](0069-token-scopes-are-enforced-and-budgets-are-real.md); per-repository
  narrowing remains a larger design than the clients already send.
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
