# 0005 — Authorization: the store decides, roles are GitHub's

- **Status:** Accepted (amended: fixed roles only)
- **Date:** 2026-11-21

## Context

Access could be derived from IdP claims or from stored membership. `gh` derives
its view of what you may do from GitHub-shaped fields, and clients gate
behaviour on them.

## Decision

The store is authoritative for permissions. Roles are GitHub's fixed set:
`admin`, `maintain`, `write`, `triage`, `read` — no custom roles. An
organisation's base permission is configurable as `none`, `read`, or `write`.
OIDC groups may be mapped onto organisations and teams, as configuration.

Advanced configuration is never a paid tier.

## Consequences

- The repository payload carries `permissions: {admin, maintain, push, triage,
pull}` and GraphQL reports `viewerPermission`, so `gh` and editors work
  without translation.
- Custom roles are excluded because they would need downward projection into
  those fields, and a projection that over-reports is a security bug.
- Visibility interacts with org membership: `internal` is readable by signed-in
  accounts, `private` is not. See [0006](0006-repository-ownership.md).
