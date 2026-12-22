# Architecture

## The shape

```
git / gh / editor
        │ HTTPS
        ▼
     proxy ─────────── :443
        │                    │
        │ /owner/repo.git    │ /api/v3, /api/graphql
        ▼                    ▼
     Enroute              Korrekt
   smart HTTP, S3        Hono on Bun
        │                    │
        ├── signed hooks ───▶│
        │◀───── gRPC ────────┤
                             │
                             ▼
                          rqlite (identity, policy, review state)
```

Enroute serves Git smart HTTP, stores objects in S3 and holds refs. Korrekt owns
identity, policy and review state, and answers Enroute's signed hooks. The app
never speaks the Git wire protocol, and it is the only writer to rqlite: Enroute
holds no store connection.

In the image this is an implementation detail: Enroute runs on loopback, is never
published, and is configured by the entrypoint rather than by the operator. You only meet
it directly by running the compose stack for development, which uses `github.localhost`,
the only host `gh` will accept over plain HTTP.

## What each component is trusted for

| Component | Trusted for                        |
| --------- | ---------------------------------- |
| proxy     | TLS, forwarding the client address |
| Enroute   | objects, refs, smart HTTP          |
| rqlite    | durable state, ordering            |
| runners   | running one job, nothing else      |
| IdPs      | asserting an email and groups      |

## The request path

1. A Git request reaches Enroute.
2. Enroute calls Korrekt's `authorize` hook. Unknown repository → `DENIAL_NOT_FOUND`.
3. The push proceeds; Enroute calls `pre_receive` with binary protobuf, signed.
4. Korrekt verifies the signature over the configured URL, checks the
   `Content-Digest`, decodes by hand, evaluates policy and answers.
5. `post_receive` tells Korrekt what landed, so state can be reconciled.

Fetch is authorized the same way. Neither hook fails open.

## Why the constraints exist

- **Hook bodies are read once as bytes.** The signature covers exactly those bytes;
  re-encoding breaks every call, and it fails as a bare 400.
- **Verify against the configured URL.** A proxy rewrites `Host`; Enroute signed the
  configured string.
- **Algorithm from the key.** A caller who picks `alg` can pick something forgeable.
- **A merge is a pushed commit.** `UpdateRefs` runs no hooks, so a ref move would
  bypass every policy rule.
- **One writer is gone, but ordering remains.** rqlite's leader provides it; no code
  may assume node-local state.
- **A push never creates a repository.** An unknown key is denied.
- **Enroute's ports are never published.** It terminates no TLS and authenticates no
  caller.
- **No replica holds unique state.** Any node may serve any request; the store provides
  the ordering.
- **Hooks fail closed, and so does audit.** If a check cannot be made, the answer is no.

## State

- **Git** — objects and refs, in Enroute and S3.
- **Everything else** — rows in rqlite: users, sessions, tokens, providers, orgs,
  teams, repositories' metadata, issues, pulls, reviews, approvals, checks, queue
  entries, audit records, settings.
- **Uploads** — objects in Korrekt's own bucket: avatars, release assets and run
  artifacts ([0024](./decisions/0024-file-storage.md)). Downloads are streamed through
  the app, never presigned, so authorization stays in Korrekt. A deployment with no
  bucket configured keeps them under `KORREKT_DATA_DIR` on the data volume instead.
- **Job logs** — chunk objects in the same bucket, one per append, counted by the job
  record. An append is one small PUT, never a read-modify-write of the whole log.
- **Nothing unique** — on a replica's disk. With a bucket, uploads and logs are objects
  and every other write is a store row; the volume holds only a legacy single-file log,
  which a deployment upgraded from an older build still reads.

Migrations are ordered SQL files applied on boot under a store-side lock. A replica
whose schema version does not match its binary refuses to serve.

## Surfaces

| Surface | Route                         | Consumers                   |
| ------- | ----------------------------- | --------------------------- |
| Git     | `https://HOST/OWNER/REPO.git` | git, editors                |
| REST    | `/api/v3`                     | gh, scripts, the UI         |
| GraphQL | `/api/graphql`                | gh pull requests and issues |
| Pages   | `https://HOST/…`              | browsers                    |
| Hooks   | `/api/enroute/hooks`          | Enroute only                |
| Docs    | `/docs`                       | browsers, no sign-in        |

The UI is a client of REST and GraphQL, in-process. There is no privileged read
path from a page into the store.

## Background work

Webhook deliveries, email, merge-queue entries and job leases are tables with
leases. Any replica may claim any row; an expired lease is reclaimed. There is no
leader election in the application and no in-memory queue that matters.

## Enroute's hook settings

The compose stack leaves the choice of hooks to `.env`; the release image turns
all four on and does not offer the flag. `docs/admin/configuration.md` documents
what an operator sets, so these live here rather than there.

| Variable              | Meaning                                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------------------------- |
| `ENROUTE_HOOKS_FLAGS` | the flags Compose passes to Enroute; `--enable authorize,visible_refs,pre_receive,post_receive` turns policy on |
| `ENROUTE_HOOKS_URL`   | the endpoint URL Enroute signed; verification uses exactly this string, never the arriving host                 |
| `ENROUTE_HOOK_PUBKEY` | path to the signing key's SPKI PEM (default `/keys/hooks-signing-key.pub.pem`)                                  |
| `ENROUTE_GRPC`        | Enroute's gRPC listener (default `enroute:50051`); never published                                              |
| `KORREKT_GIT_URL`     | Enroute's Git listener as this process reaches it (default `http://enroute:8080`), on the private network       |

An empty `ENROUTE_HOOKS_FLAGS` leaves hooks off: every Git request succeeds and
anyone who can reach the proxy can read or push. Enable `authorize`,
`visible_refs`, `pre_receive` and `post_receive` together — `authorize` alone
silently disables branch protection.

Getting `ENROUTE_HOOKS_URL` wrong does not fail loudly at boot: every hook arrives
signed for a different string and is refused, so every Git request fails with a 401. It must equal the URL in Enroute's configuration, byte for byte.
