# Security

This page states what Korrekt defends against, and what it does not. A forge that
is vague about that is worse than one with fewer features.

## Trust boundaries

| Component          | Trusted for                                    | Not trusted for                       |
| ------------------ | ---------------------------------------------- | ------------------------------------- |
| The proxy          | terminating TLS, forwarding the client address | authentication                        |
| Enroute            | Git objects, refs, smart HTTP                  | authorization, policy                 |
| Runners            | executing a job                                | anything beyond that job's capability |
| Identity providers | asserting an email and groups                  | repository permissions                |
| Uploaded content   | nothing                                        | nothing                               |

## Hooks

Hook bodies are read once as bytes and the signature is verified against the
**configured** endpoint URL, never the arriving `Host` or path, because a proxy
rewrites those and Enroute signed the configured string. The `Content-Digest` is
verified against the bytes. Only one covered-component list is accepted, so a
caller cannot drop the digest from the signature. The algorithm comes from the key,
never from the message. Any failure denies the Git request.

## Policy

One module answers every access question, for REST, GraphQL, pages and the
`authorize` hook. A merge is a pushed commit, so `pre_receive` runs; a merge never
moves a ref to skip policy. A push cannot create a repository.

## Secrets

| Secret              | Where it lives           | Rotation                           |
| ------------------- | ------------------------ | ---------------------------------- |
| session secret      | environment              | signs everyone out                 |
| hook public key     | environment (production) | with Enroute's key                 |
| OIDC client secrets | store                    | in the provider settings           |
| mirror credentials  | store, encrypted         | in the mirror settings             |
| CI OIDC signing key | environment              | invalidates outstanding job tokens |

The store is treated as privileged: it holds session ids, token hashes and
provider secrets. Protecting it is protecting all three.

## What Korrekt does not defend against

- **A compromised host.** Root on the host reads every secret and every volume.
- **A malicious administrator.** Administrators can mint recovery codes and change
  policy; the audit log records it, nothing prevents it.
- **Untrusted CI on a shared runner.** A job's capability is limited, but the
  machine it runs on is not. Run untrusted pipelines on disposable workers.
- **Denial of service by volume.** Quotas and rate limits bound the cheap abuse;
  they do not stop a determined flood.
- **Secrets in your repository.** Korrekt serves what you commit.

## Reporting

Report a vulnerability privately to the maintainers rather than in a public issue.
Include the version, the request, and what you observed.
