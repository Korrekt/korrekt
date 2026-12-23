# Security

This page states what Korrekt defends against, and what it does not. A forge that
is vague about that is worse than one with fewer features.

## Trust boundaries

| Component          | Trusted for                                    | Not trusted for                       |
| ------------------ | ---------------------------------------------- | ------------------------------------- |
| The proxy          | terminating TLS, forwarding the client address | authentication                        |
| Git storage        | Git objects, refs, smart HTTP                  | authorization, policy                 |
| Runners            | executing a job                                | anything beyond that job's capability |
| Identity providers | asserting an email and groups                  | repository permissions                |
| Uploaded content   | nothing                                        | nothing                               |

## Hooks

Hook bodies are read once as bytes and the signature is verified against the
**configured** endpoint URL, never the arriving `Host` or path, because a proxy
rewrites those and the Git server signed the configured string. The `Content-Digest` is
verified against the bytes. Only one covered-component list is accepted, so a
caller cannot drop the digest from the signature. The algorithm comes from the key,
never from the message. Any failure denies the Git request.

## Policy

One module answers every access question, for REST, GraphQL, pages and the
`authorize` hook. A merge is a pushed commit, so `pre_receive` runs; a merge never
moves a ref to skip policy. A push cannot create a repository.

## Pages

Every HTML page the web tier serves carries a `Content-Security-Policy`. `script-src`
allows the site's own bundle and the inline scripts the pages write, each named by the
SHA-256 of its text (`src/web/csp.ts`); an injected script has no hash to match, so a
hole in the HTML escaping is a broken page rather than execution. `style-src` keeps
`'unsafe-inline'` because the console places its panes with inline style attributes, and
style is not a script sink. Assets, avatars and the API carry no policy.

## Tokens and budgets

A personal access token is a row in the store, and its scope list is enforced on REST,
GraphQL and the Git authorize hook (0069). The six scopes are `repo`, `read:org`,
`admin:repo_hook`, `workflow`, `delete_repo` and `user`; a token is a ceiling under the
account, so the account's roles still decide and the list only narrows. A session cookie
is the account and is not scope-limited. A refusal is `403` with `X-OAuth-Scopes` and
`X-Accepted-OAuth-Scopes`, so a client can tell which scope was missing.

Budgets are real, per principal and resource: 5,000 requests an hour for an authenticated
caller, 60 an hour for an anonymous address, 30 a minute for search, and a separate
GraphQL bucket with the same hourly numbers. The counter is a store row charged by one
conditional upsert, so every replica spends the same budget, and a refusal writes nothing.
A store that cannot be read answers `500` rather than allowing the request. `GET
/api/v3/rate_limit` reports the caller's actual counters, and every response carries them
in `X-RateLimit-*`.

The exception is a deployment whose store is the JSONL double used by hook-only tests:
it keeps a process-local counter. That shape is not replica-safe and must not be used to
serve the API; the SQL store is what production injects.

## Secrets

| Secret              | Where it lives                                               | Rotation                           |
| ------------------- | ------------------------------------------------------------ | ---------------------------------- |
| session secret      | environment                                                  | signs everyone out                 |
| hook public key     | a file the environment points at                             | with the storage's key             |
| OIDC client secrets | store for provider rows; the upstream one in the environment | in the provider settings           |
| mirror credentials  | store, encrypted                                             | in the mirror settings             |
| CI OIDC signing key | environment                                                  | invalidates outstanding job tokens |

The store is treated as privileged: it holds session ids, token hashes and
provider secrets. Protecting it is protecting all three.

## What Korrekt does not defend against

- **A compromised host.** Root on the host reads every secret and every volume.
- **A malicious administrator.** Administrators can mint one-time codes and change
  policy; the audit log records it, nothing prevents it.
- **Untrusted CI on a shared runner.** A job's capability is limited, but the
  machine it runs on is not. Run untrusted pipelines on disposable workers.
- **Denial of service by volume.** Per-principal budgets bound the cheap abuse and a
  flood from one address is refused (`429`), but an attacker with many addresses is
  still a volume problem the application does not solve; a proxy-level limit is the
  layer for that.
- **Secrets in your repository.** Korrekt serves what you commit.

## Reporting

Report a vulnerability privately to the maintainers rather than in a public issue.
Include the version, the request, and what you observed.
