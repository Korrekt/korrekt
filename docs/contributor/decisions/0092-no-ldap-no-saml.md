# 0092 — No LDAP and no SAML; OIDC is the only upstream identity protocol

- **Status:** Accepted (extends [0003](0003-identity.md))
- **Date:** 2026-11-26

## Context

[0003](0003-identity.md) makes identity passwordless and configurable: zero, one or many OIDC
providers, passkeys and one-time codes. It does not mention LDAP or SAML, and two migration
reviews have now treated their absence as a gap to close.

They are not the same thing as a missing page. A directory bind and a SAML assertion are
upstream credential protocols with their own lifecycle, configuration surface and failure
modes. Implementing either would make Korrekt a second identity authority beside OIDC, and
every access decision would have to answer which one spoke.

## Decision

- **Do not implement LDAP or SAML.** OIDC is the only upstream identity protocol. A
  deployment whose directory speaks only LDAP or SAML puts an OIDC bridge in front; this
  product does not bind to a directory and does not accept SAML assertions.
- **No queue item.** It is refused, not deferred; the roadmap lists it under **Not planned**.
- **Passkeys and one-time codes remain the local paths** ([0003](0003-identity.md)). They are
  not a substitute for directory federation, and the documentation says so.

## Consequences

- A GitLab or JIRA migration that requires LDAP or SAML is blocked by decision, not by an
  unfinished feature. The answer is an OIDC bridge, not another protocol in this codebase.
- The identity surface stays one protocol wide: one provider shape, one set of claims, one
  set of failure modes.
- Changing this needs a new decision that supersedes this one, not a pull request that adds
  a provider kind.
