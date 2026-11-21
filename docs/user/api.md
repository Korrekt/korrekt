# API

Three tiers, in order of construction: Git smart HTTP, REST under `/api/v3`, and
GraphQL under `/api/graphql`. The web interface is a client of the same tiers, so
anything working in the browser is expected to work for a script.

## REST

The shape is GitHub's: `/repos/{owner}/{repo}`, `/repos/{owner}/{repo}/issues`,
`/repos/{owner}/{repo}/pulls/{number}`, `/orgs/{org}/teams`, `/notifications`,
`/search/issues`.

Authentication is a token in `Authorization: Bearer …`, or a session cookie for
browser requests. Responses carry GitHub's pagination headers, and accept
`?page=` and `?per_page=`.

Repository payloads carry `permissions: {admin, maintain, push, triage, pull}`,
which is what clients use to decide what to offer.

```sh
curl -H "Authorization: Bearer $TOKEN" https://HOST/api/v3/repos/OWNER/REPO
```

## GraphQL

`POST /api/graphql` with `{"query": …, "variables": …}`. The schema is a subset of
GitHub's public schema, grown from what `gh` sends rather than guessed:
`repository`, `pullRequest`, `issue`, `viewer`, `search`, their connections, and
the mutations `gh pr` and `gh issue` use.

`viewerPermission` reports `ADMIN`, `MAINTAIN`, `WRITE`, `TRIAGE` or `READ`.

## Extensions

A few things Korrekt knows have no GitHub field:

- **Approval requirements.** Per-path requirements, their counts, who satisfied
  them and which approval attaches to which requirement. Surfaced on the pull
  request's merge status.
- **Proposal branches.** A pull request notes that its head is a proposal and who
  owns it.
- **Job identity.** CI tokens carry claims GitHub does not name.

Extensions are additive fields, never a changed meaning for an existing one.

## Errors

| Status | Meaning                                                                         |
| ------ | ------------------------------------------------------------------------------- |
| 401    | you are not who you say you are                                                 |
| 403    | you are known, and may not do this                                              |
| 404    | it does not exist, or you may not know that it exists                           |
| 409    | the request conflicts with current state (a team fed by an IdP, a stale branch) |
| 422    | the request is well-formed and invalid (a rule naming an unknown team)          |
| 500    | we could not check, so we refused                                               |
