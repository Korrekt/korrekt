# 0008 — API-first, in three tiers, GraphQL mandatory

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

`gh` implements pull requests and issues over GraphQL — `CreatePullRequest`,
`closePullRequest`, `markPullRequestReadyForReview`, listing, and
`suggestedActors` are GraphQL; only incidental operations use REST. The CLI
builds queries dynamically from Go structs, so a stub cannot satisfy it.

## Decision

The surface is built in three tiers, in this order:

1. **Git smart HTTP** plus the `authorize` hook — Enroute does this.
2. **REST** under `/api/v3` — `gh auth`, repository operations, `gh api`.
3. **GraphQL** under `/api/graphql` — pull requests, issues, and what `gh` asks
   for next.

GraphQL is mandatory. There is no go/no-go checkpoint after REST, because the
answer is already known.

## Consequences

- GraphQL is schema authoring against GitHub's published schema, with a real
  executor; `graphql` is a runtime dependency for that reason.
- Query shapes are captured from `gh` with `GH_DEBUG=api` and added to the test
  suite rather than guessed.
- The UI consumes the same tiers ([0018](0018-ui-is-an-api-client.md)), so a
  working page is evidence the API works.
