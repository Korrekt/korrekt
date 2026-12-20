# 0069 — Token scopes are enforced and budgets are real

- **Status:** Accepted (implements the follow-up named by [0067](0067-personal-access-tokens.md))
- **Date:** 2026-11-23

## Context

[0067](0067-personal-access-tokens.md) made a personal access token a registry row with a
scope list, and said plainly what was still missing: the list was recorded and displayed,
but any token could do everything its account could. A token minted to read code could
delete a repository, rewrite webhooks and dispatch pipelines. That is not a scope; it is a
label.

The budget was in the same state. `GET /rate_limit` answered the literals `5000` and
`4999`, and every response carried `X-RateLimit-*` constants. A client that paces itself
on those headers was pacing itself on a number nobody counted. A limit that is a constant
cannot refuse anything, which makes it a promise the server does not keep.

## Decision

### The scope vocabulary

Six scopes, each of which gates at least one route. A name nothing checks is worse than an
absent one: it makes the token page claim a restriction the server does not apply.

| Scope             | Gates                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repo`            | Repository data: reads of a private repository, all writes, issues, pulls, releases, search, checks, the runner protocol, and Git access (clone and push). |
| `read:org`        | Reading an organisation, its members, its teams, its audit log and `/user/orgs`.                                                                           |
| `admin:repo_hook` | Repository and organisation webhooks, including their deliveries and pings.                                                                                |
| `workflow`        | Starting, cancelling and re-running a pipeline: every write under `/repos/{owner}/{repo}/actions`.                                                         |
| `delete_repo`     | `DELETE /repos/{owner}/{repo}`, and only that: deleting a hook, label or branch is a different operation with a different scope.                           |
| `user`            | The caller's own profile, emails, passkeys, follows, stars, subscriptions and notification preferences.                                                    |

`gist` is absent because no gist route exists. `admin:org`, `write:org` and
`admin:org_hook` are absent because this installation maps org writes onto `repo` and org
hooks onto `admin:repo_hook`; inventing GitHub names for distinctions nothing enforces
would make `X-Accepted-OAuth-Scopes` lie.

The route table is one function, `acceptedScopes` in `src/api/v3/scopes.ts`. It answers
both enforcement and `X-Accepted-OAuth-Scopes`, so the scope `gh` is told to ask for is
the scope the server checks. Two lists would drift, and the drift is silent.

### Where the ceiling applies

A personal access token is a **ceiling under the account**, never a grant. After the scope
check, every route still resolves the caller's access from the store (0005); a scoped
token does not widen it.

- **REST.** Every `/api/v3` request authenticated by an opaque token is checked before the
  route runs. Denial is `403` with GitHub's body
  (`{"message":"Resource not accessible by personal access token"}`), the token's real
  scopes in `X-OAuth-Scopes` and the required scope in `X-Accepted-OAuth-Scopes`.
- **GraphQL.** The whole schema is the repository surface, so a token needs `repo` for
  `/api/graphql`. A check that covered only REST would leave the largest surface reachable
  by writing a query instead of a path.
- **Git.** `decideAuthorize` refuses a token without `repo` for a private read and for
  every push. It may still read a public repository, exactly as an anonymous caller may —
  the token is narrower than the account, not narrower than the world.
- **A session is the account.** A browser session cookie carries no scopes and is not
  checked: the person signed in, and the browser is not a credential handed to a script.
  It is still counted against a budget, because a page's API calls are API calls (0018).

A valid token that is too narrow is `403`, distinct from `401` ("not who you say") and
from a route's own `403` ("the account may not"). The two headers carry the distinction a
client needs: the scopes it has and the scope the operation accepts.

### Pre-0069 rows

Before this record every token minted here carried exactly
`["repo", "read:org", "read:user", "user:email"]`, and nothing checked it. That row is a
compatibility case, answered in one place (`effectiveTokenScopes` in `src/auth/scopes.ts`):

- An **empty** scope list, or one that names a scope only the pre-0069 list carried
  (`read:user`, `user:email`), is treated as carrying the full `TOKEN_SCOPES` set. Those
  tokens were minted to be unrestricted; refusing `/user`, hooks, CI control and
  repository deletion would silently brick them.
- A list made only of modern scope names is enforced **exactly as stored**. In particular
  `["repo"]` stays narrow, even though `repo` also appears in the legacy list: it is a
  token somebody narrowed after enforcement existed.

Normalisation happens where the credential is verified, not at each route, so
`X-OAuth-Scopes`, enforcement and the Git authorize hook all see the same effective set.
A header that reported the stored four while the token could do six would under-report
what the token can do, which is the opposite of what `gh` reads it for.

**Removal condition:** delete `LEGACY_TOKEN_SCOPES` and the normalisation branch when no
pre-0069 row exists. For this project the condition is already true — Korrekt has not
shipped and there are no production installs — so the shim exists only to protect a
development instance and anyone who tested, and should be removed in the first cleanup
after those rows are gone.

### The budgets

| Principal                        | `core`       | `search`    | `graphql`    |
| -------------------------------- | ------------ | ----------- | ------------ |
| authenticated (token or session) | 5,000 / hour | 30 / minute | 5,000 / hour |
| anonymous (per client address)   | 60 / hour    | 30 / minute | 60 / hour    |

Each resource is a separate bucket, so a search cannot spend the read budget and a GraphQL
query cannot spend the REST budget. The principal is the token or session subject; an
anonymous caller is keyed by `ip:<address>` from the proxy's forwarded address. A missing
address shares one `ip:unknown` budget rather than every caller getting a fresh one.

A window is fixed, not sliding: `window_start = floor(now / windowSeconds) * windowSeconds`.
A fixed window is the only shape that can be charged in one statement, and one statement
is what makes concurrent replicas safe.

### Where the counter lives

One row per `(principal, resource)` in `api_usage`:

```sql
INSERT INTO api_usage (principal, resource, window_start, used)
VALUES (?, ?, ?, 1)
ON CONFLICT(principal, resource) DO UPDATE SET
  window_start = excluded.window_start,
  used = CASE WHEN api_usage.window_start = excluded.window_start
              THEN api_usage.used + 1 ELSE 1 END
WHERE api_usage.window_start <> excluded.window_start OR api_usage.used < ?
RETURNING window_start, used
```

- The **store**, not a process, is authoritative. That is the point (0007): any replica
  answers any request, and a counter in one replica's memory would let a caller spend a
  fresh budget on every node. The leader serialises the row.
- It is **one statement**. A read-then-write would let two simultaneous requests both see
  the last slot and both be allowed; a conditional upsert cannot.
- A **denial writes nothing**. Once the budget is spent the `WHERE` matches no row,
  `RETURNING` is empty, and the answer is `429` with `Retry-After` and the GitHub error
  body. A flood of refusals cannot push the stored count past the limit or need repair.
- A store failure is `500`, never a free pass: "I cannot check" is not "you may".
- `/rate_limit` peeks the three buckets without spending them and reports the caller's
  real numbers. It is itself charged to `core`, so its body and its headers agree.

The counter's schema is migration `0007-api-usage.sql` (the table and its window index).
Rows are small and bounded by principals and three resources; old windows are harmless
and can be pruned by `(resource, window_start)`.

A deployment whose store is the JSONL double (hook-only tests) has no counter table. There
the router keeps a process-local Map. That is honest for a test and **not** a replica-safe
budget; every deployment that serves people has the SQL store and injects its `usage`.

## Consequences

- **Default tokens carry all six scopes.** The Access tokens page offers the vocabulary as
  checkboxes, all ticked, and the device flow mints `ACCESS_TOKEN_SCOPES`, so `gh auth
  login` keeps working and a fresh token behaves as it did before enforcement. Unticking
  one narrows the row to what is left. An empty selection is refused rather than stored:
  an empty list is what a pre-0069 row carries, and `effectiveTokenScopes` reads it as the
  whole vocabulary, so "no scopes" has no spelling and the page says "pick at least one".
- **Old rows are not bricked.** A token minted before 0069 is normalised to the full
  vocabulary at verification, so it keeps the reach it had when it was minted. A token
  minted with a modern, narrower list is enforced exactly. `read:user` and `user:email`
  are never enforced names; their only role is to identify a pre-0069 row.
- **A narrow token is refused on a public read.** `GET /repos/{owner}/{repo}` through a
  token without `repo` is `403` even when the repository is public, although the same
  request without a credential is `200`. The token is a ceiling on what _this credential_
  may do; an anonymous request is the way to read what the world may read. The alternative
  — silently falling back to the account's public access — would make the scope list false.
- **Organisation administration rides on `repo`.** There is no site-admin or org-admin
  scope in the vocabulary, so `/admin/*` requires the coarsest token scope; the route's
  own administrator check still decides. A token minted only to read organisations cannot
  administer the instance.
- **Git is covered by `repo`.** The authorize hook is not REST, but leaving it unchecked
  would have made every scope rule bypassable with `git clone` and a push.
- **The headers are honest on failures too.** A `401`, a scope `403`, a `429` and a
  successful response all carry `X-RateLimit-*`; the 401 is charged to the anonymous
  budget because it is still a request.

## Rejected alternatives

- **Counters in process memory.** They do not survive a second replica, and a budget that
  resets by load balancer is not a budget.
- **A sliding window.** It needs several rows per principal or a read and a write; the
  extra accuracy does not buy anything a fixed window's reset header cannot express.
- **Scopes as signed claims.** 0067 already rejected this for personal tokens: a list in a
  signed blob cannot be narrowed or revoked after minting.
- **Per-repository fine-grained scopes.** 0004 wanted them; they are a larger design than
  the GitHub vocabulary clients already send, and this record does not claim them.
- **Refusing anonymous search at 10 a minute.** GitHub does; the deliverable names one
  search budget, and inventing a second anonymous number would be a number nobody chose.
