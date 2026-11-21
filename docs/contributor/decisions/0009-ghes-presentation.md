# 0009 — Korrekt presents itself as GitHub Enterprise Server

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

For any host that is not `github.com`, not `*.ghe.com` and not
`github.localhost`, `gh` derives `/api/v3` and `/api/graphql` and assumes
`https://`. Presenting as GHES also puts the CLI on older, simpler code paths.

## Decision

`https://HOST/api/v3/` serves REST, `https://HOST/api/graphql` serves GraphQL,
and `HOST` serves Git. The advertised enterprise version is a single documented
**current-GA constant**, not a setting.

## Consequences

- `gh` reads `GH_ENTERPRISE_TOKEN` / `GITHUB_ENTERPRISE_TOKEN` for such a host,
  not `GH_TOKEN`; documentation must say so.
- A client that gates a feature on the reported version gets that version's
  behaviour. Moving the constant is a decision with a compatibility test, not an
  edit.
- Local development uses `github.localhost`, the only host `gh` will talk to
  over plain HTTP.
