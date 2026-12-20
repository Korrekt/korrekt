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

## Token scopes

A personal access token carries a list of scopes, and the server checks it. A token is a
ceiling under your account, not a second identity: your group membership still decides
what the account may do, and the scope list narrows it further.

| Scope             | What it allows                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| `repo`            | Repository data: private reads, all writes, issues, pulls, releases, search, checks, and Git clone/push. |
| `read:org`        | Reading organisations, their members and teams, and `/user/orgs`.                                        |
| `admin:repo_hook` | Repository and organisation webhooks, including deliveries and test pings.                               |
| `workflow`        | Starting, cancelling and re-running a pipeline (writes under `/repos/{owner}/{repo}/actions`).           |
| `delete_repo`     | Deleting a repository. Deleting a hook or a branch is not this scope.                                    |
| `user`            | Your own profile, emails, passkeys, follows, stars and notification preferences.                         |

A token minted by `gh auth login` carries all six, so it behaves like your account. The
Access tokens page offers the same six as checkboxes, all ticked: untick what a script
does not need and the token is narrowed to what is left. At least one scope must stay
ticked, because an empty list is what a token minted before enforcement carries. A token
minted before enforcement existed carries the full set too; its
`read:user`/`user:email` entries identify such a row and gate nothing by themselves. A
token missing `repo` cannot read a private repository or push, and a token missing
`admin:repo_hook`, `workflow`, `delete_repo` or `user` is refused on those operations.

A browser session is your account and is not scope-limited: signing in to the web
interface is not the same as handing a script a token.

A refusal is `403`:

```json
{ "message": "Resource not accessible by personal access token" }
```

with two headers that say which scope the operation wanted:

- `X-OAuth-Scopes` — the scopes this token actually carries.
- `X-Accepted-OAuth-Scopes` — the scope this operation accepts, or empty when it accepts
  any token.

`gh` uses the second header to print _"this API operation needs the X scope"_. A public
repository read through a token without `repo` is refused even though the same request
without a credential succeeds; use an unauthenticated request to read what the world may
read.

## Rate limits

Every API request is charged to a budget. The budgets are separate, so a search does not
spend the read budget and a GraphQL query does not spend the REST one.

| Resource  | Authenticated  | Anonymous (per address) |
| --------- | -------------- | ----------------------- |
| `core`    | 5,000 per hour | 60 per hour             |
| `search`  | 30 per minute  | 30 per minute           |
| `graphql` | 5,000 per hour | 60 per hour             |

Every response carries the counters for the request it answers:

| Header                  | Meaning                                                   |
| ----------------------- | --------------------------------------------------------- |
| `X-RateLimit-Limit`     | The budget for this resource and principal.               |
| `X-RateLimit-Remaining` | Requests left in the current window.                      |
| `X-RateLimit-Used`      | Requests spent in the current window, including this one. |
| `X-RateLimit-Reset`     | Unix seconds when the window resets.                      |
| `X-RateLimit-Resource`  | `core`, `search` or `graphql`.                            |
| `Retry-After`           | On a `429` only: seconds to wait.                         |

A `401`, a scope `403` and a successful response carry the same headers; a request that
fails is still a request. When the budget is spent the answer is `429` with the GitHub
error body, and refused requests do not move the counter.

`GET /api/v3/rate_limit` reports all three of your buckets without spending them. Its
`rate` field is the `core` bucket, which is also the bucket that request was charged to, so
its body agrees with its headers.

Anonymous budgets are keyed by the client address the proxy forwards. A token and a
session share the subject's budget; two people never share one.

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
| 429    | the budget for this resource is spent; read `Retry-After`                       |
| 500    | we could not check, so we refused                                               |
