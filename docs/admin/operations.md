# Operations

## Health

- `GET /healthz` — process is up and the store is reachable.
- `GET /api/v3/meta` — the advertised version and instance identity.
- The status bar in the console shows store health and queue depth for
  administrators.

## Backup

Two things are stateful: the store and object storage.

**The store** is rqlite. Backups are scheduled snapshots written to S3 by the
application, plus the ledger of schema versions. A snapshot is a consistent SQLite
database at a point in time.

**Objects** are the S3 bucket itself. Use the bucket's own versioning and
lifecycle rules; Korrekt does not copy them anywhere.

```sh
bun run backup --to s3://BUCKET/korrekt/store-$(date +%F).db
```

## Restore

Restore into an empty cluster, then start the app normally.

```sh
bun run restore --from s3://BUCKET/korrekt/store-2026-01-31.db
```

The restore refuses a snapshot whose schema version this binary does not know, and
refuses one whose bytes do not match the manifest. Both are deliberate: an older binary
must not open a newer database and guess, and a corrupted snapshot must not be opened at
all. rqlite 10 restores through `-auto-restore` with an S3 or GCS source, so the script
prints that configuration rather than pretending a local path works.

## Upgrades

1. Read the release notes; check whether the Enroute tag moved.
2. Change pinned tags in `compose.yaml`. Never `latest`.
3. Pull, then restart one replica at a time.
4. Watch the store: the first replica applies migrations under a lock and gates on
   the schema version; the others wait for it.
5. Once a new replica is serving, fill in pull-request sizes and commit counts for
   records written by the previous version. The backfill is idempotent, only rewrites a
   record whose stored size is missing, describes a different head/base, or has no commit
   count, and is safe while replicas serve.
   It reads the store through the app's own environment, so run it where the app runs —
   from a checkout on the host the store address is the compose service name and is not
   reachable:

   ```sh
   docker compose exec -T app bun scripts/backfill-pull-stats.ts --dry-run
   docker compose exec -T app bun scripts/backfill-pull-stats.ts
   ```

   It prints a per-repository summary (`uncounted` counts pull requests whose sizes are
   current but whose commit count has never been measured). Until it runs, such pulls
   answer `null` for `additions`, `deletions`, `changed_files` and `commits`; they do not
   answer `0`. A pull with more than 300 commits stays uncounted: the walk is bounded, and
   a capped number is not reported as a total.

6. Derive the issue and pull search index if you are upgrading from a version before it.
   The migration creates the tables and marks the index incomplete when the store already
   holds records; until the backfill runs, search scans and is correct but slow. It is not
   run at boot because a real instance's backfill exceeds the store client's timeout, and a
   boot that fails is worse than a search that is slow until the command is run.

   ```sh
   docker compose exec -T app bun scripts/backfill-search.ts --dry-run
   docker compose exec -T app bun scripts/backfill-search.ts
   ```

   A fresh install needs no backfill: it starts complete, and every later write maintains
   its own index rows. The script prints the row counts it would derive; it is idempotent
   and safe to run while replicas serve.

A replica whose schema version does not match refuses to serve rather than
serving half-understood data. During a rollout this means traffic drains to the
replicas that match, and a mismatch is loud in the logs.

## Replicas

Any replica may serve any request. Reads for sessions, tokens, permissions and
accounts go to the store's leader; lists, issues and search may be answered by any
node and may be a fraction of a second stale. There is no sticky session and no
node-local state.

## Logs

Structured JSON on stdout: request id, actor, route, status, duration, and the
decision taken by the policy evaluator for anything that was refused. Secrets and
tokens are never logged; a value that looks like a credential is redacted before
it reaches a log line.

## Queues

Webhook deliveries, email, and merge-queue entries are tables with leases. A
leased row whose lease expires is reclaimed by another replica, so a dead replica
costs a delay rather than a stuck job. Queue depth and oldest-entry age are the
two numbers worth alerting on.

## Routine checks

- Snapshot restored somewhere, recently enough that you would trust it.
- Object bucket has versioning on.
- No queue older than its oldest expected retry.
- Nobody has a token with no expiry (there is no such token; if you see one, it is
  a bug worth reporting).
