# Architecture

## The shape

```
client ──TLS──▶ proxy ──▶ app ──gRPC──▶ enroute ──▶ S3
                            │
                            └──▶ rqlite (store)
```

Enroute serves Git smart HTTP, stores objects in S3 and holds refs. Korrekt owns
identity, policy and review state, and answers Enroute's signed hooks. The app
never speaks the Git wire protocol.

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
