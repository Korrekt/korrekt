# Operations

## Health

- `GET /healthz` — the process is up. Liveness only; it reads nothing, so a dead store
  does not make it fail.
- `GET /readyz` — `200` when this replica can serve: the repository registry has loaded
  and the store reports no corruption. `503` otherwise, with `details` naming the
  registry, the repository count and the corruption state. Point the proxy and any
  orchestrator at this one.
- `GET /metrics` — the counters this process keeps, in Prometheus text form.
- `GET /api/v3/meta` — the advertised version and instance identity.
- `GET /api/v3/admin/diagnostics` — the stored schema version, corruption state, the
  lease queues with their oldest entry's age, and the store's status. Administrator
  token required. **Admin → Diagnostics** renders the same answer for an operator who is
  already signed in; the page says when the store did not answer rather than showing
  zeros.

## Backup

Three things are stateful: the store, Enroute's objects and Korrekt's own bucket (or the
app's data volume, when no bucket is configured).

**The store** is rqlite. A backup is rqlite's own consistent copy of the SQLite
database at one point in time — answered by the leader for
`GET /db/backup?level=strong&fmt=delete` — not a copy of a node's data directory.
`fmt=delete` is not cosmetic: rqlite's default copy is a WAL database, and a WAL
database cannot be opened read-only unless a `-shm` file can be written beside it,
which a verified snapshot mount is not.

```sh
docker compose exec -T app bun scripts/backup.ts --out /data/backups/2026-11-21
```

The script writes `store.db` and `manifest.json` (size and sha256 of every file).
Upload both: a snapshot without its manifest cannot be verified and is refused.
Scheduling is the platform's job — a cron entry or a systemd timer that runs that
command and uploads the directory. A backup taken by a thing that is down is not a
backup.

**Uploads** are objects in Korrekt's bucket: avatars, release assets and run artifacts
([0024](../contributor/decisions/0024-file-storage.md)). Back the bucket up with the
provider's own tooling and keep it beside the store snapshot; the store's rows describe
objects that the snapshot does not contain. A deployment with no bucket configured keeps
them under `KORREKT_DATA_DIR` on the data volume, which then must be mounted into every
replica that serves a download.

**Job logs** are chunk objects under `repos/<key>/runs/<run>/logs/`, one per append, so
no replica has to share a volume to serve a run page. A deployment with no bucket keeps
them on the volume with everything else.

The Enroute volume is stateful too. It holds Git objects and refs, it is not in the
store snapshot, and restoring one without the other gives you a forge whose issue
history points at commits nobody has. Back it up with Enroute's own procedure.

## Restore

Restore into an empty cluster, then start the app normally. There are two honest
paths, because rqlite has two.

**A snapshot you have on disk** — verified, then loaded with `POST /db/load`:

```sh
# Run where the fresh node is reachable, with the snapshot directory mounted.
bun run restore --from /snapshots/2026-11-21 --load http://restore-rqlite:4001
```

`restore` checks the manifest, every file's checksum and the schema version first,
then uploads the SQLite file itself. `/db/load` replaces the node's data entirely,
so the target must be a fresh node with no writes of its own. A node that has just
elected a leader answers `500 store not ready` for a moment; the script waits for it
rather than reporting a failure.

**A snapshot in a bucket** — `-auto-restore` is the configuration rqlite starts
with, printed when `--load` is absent:

```sh
bun run restore --from ./snapshots/2026-11-21 --s3-url s3://BUCKET/korrekt/store.db
```

rqlite 10 accepts S3 or GCS there and never a local path. Only the node that becomes
leader loads the data; the rest replicate it.

Both paths refuse a snapshot whose schema version this binary does not know, and one
whose bytes do not match the manifest. Both are deliberate: an older binary must not
open a newer database and guess, a corrupted snapshot must not be opened at all, and a
replica that booted anyway would serve half-understood data.

## Upgrades

1. Read the release notes; check whether the Enroute tag moved. The two tags behave
   differently, and only one of them is a restart.
2. Change pinned tags in `compose.yaml`. Never `latest`.
   - **Korrekt's tag** is the schema version. The steps below are its upgrade.
   - **Enroute's tag** is a restart only when its notes say the storage format did not
     change (0.4.0 → 0.4.1 was such a release). Any Enroute `0.x` release may change the
     format, and one that did cannot read what the earlier release wrote
     ([0002](../contributor/decisions/0002-containers-pinned.md)). That is not a restart:
     it is a migration into a new deployment that copies every repository over Git while
     the old one keeps serving. The bucket's `cluster/format` object names the release that
     created it, and a node refuses to start on one a later release created. Follow
     Enroute's own upgrade notes for that move; production packaging for it is not defined
     here.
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
node-local state. A session cookie and a personal access token are verified against
the same shared secret and the same store, so a request that landed on one replica is
valid on the next.

A merge-queue entry is guarded by a lease row whose id is derived from the repository
and pull number, so two replicas that pick up the same entry insert the same row and
exactly one claims it. The holder renews while the merge runs; a replica that dies
stops renewing, the lease expires, and the sweep re-runs that repository. An entry
that is reclaimed after a merge already landed is settled as merged rather than merged
again. The webhook and mail queues work the same way, with one lease row per job.

`/healthz` names the replica when `KORREKT_INSTANCE` is set. That number is what
answers "which one served this", and it is what the drill below reads.

## Drills

Three promises cannot be tested in-process: that several replicas behind one proxy are
interchangeable, that losing the store's leader is a delay rather than an outage, and
that a snapshot becomes a running forge again. All three are drilled against real
containers. None runs in `bun test` without its flag.

### The HA drill

```sh
bun scripts/ha-drill.ts           # run, then remove containers, networks and volumes
bun scripts/ha-drill.ts --keep    # leave the stack up for inspection
bun scripts/ha-drill.ts --only failover   # just the two store steps, on a live stack
KORREKT_HA=1 bun test tests/ha-live.test.ts
```

It brings up `compose.ha.yaml` — the development stack with the app replaced by three
replicas and the single store replaced by a three-node rqlite cluster, all behind the
same proxy. The store's one address is the proxy's own `:4001` site,
`http://rqlite.cluster:4001`, which round-robins over the voters; rqlite forwards a
follower's write to the leader, so every step in the drill also goes through Raft, not
just the two that kill a store node. The proxy publishes on loopback 18080/18443 so it can
run beside the development stack, Enroute still publishes nothing, and the project name is
`korrekt-ha`, so it cannot touch development containers or volumes. A run takes about
two and a half minutes; the long steps are lease timeouts, not waits-for-nothing.

| Step                                                                  | Promise it exercises                    | What a failure means                                                                |
| --------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| Concurrent requests reach more than one replica                       | Any replica may serve any request       | The proxy is pinned to one upstream, or a healthy replica was removed from rotation |
| A token and a session minted by one replica are accepted by all three | No node-local state                     | A per-process signing key, or a session held in memory                              |
| A merge lease held by a killed replica is reclaimed after the TTL     | Any replica may claim any row           | A merge stuck in `merging` forever, or two replicas merging one entry               |
| A webhook delivery whose replica is killed mid-flight is settled once | Queue rows are leases, not attempts     | A delivery sent twice, or lost with the process                                     |
| A snapshot loads into a fresh node and reads back through the API     | The backup is a database, not a ritual  | The backup half of this document is fiction                                         |
| A replica whose store schema is ahead of its binary refuses to serve  | No half-understood data                 | A rollout serving columns its binary does not know                                  |
| The store's leader is killed and an issue is written and read back    | A lost voter is a delay, not an outage  | No new leader was elected, the app stopped answering, or the write never landed     |
| A write issued during the election is refused, not silently dropped   | A write is never reported done and lost | A 2xx for a row that does not exist, or a hang past the client's timeout            |

Each failure is reported with the step, what was expected and what was observed, and
every wait is bounded — a broken deployment fails the drill rather than hanging it.

The two store steps kill the leader found in `/status`, wait (bounded) for a different
node to be elected, then write through the proxy — the second step issues its write in
the window between the kill and the election. On this host the killed leader was replaced
in 0.9–2.2 seconds across repeated runs (Raft's election timeout is one second), and the
write issued during the election answered `500 Server Error` after 0.9–1.5 seconds: a
failure the client can see and retry, not a success for a row that was never written. The
drill asserts the property, not the number; `500` is the API's generic unhandled-error
answer, and the app does not retry a write itself because one that landed twice is worse
than one the client can repeat.

**What the drill does not prove.** It kills one store voter at a time; two at once is not
covered, and must not be presented as survivable — with two of three gone there is no
quorum and the store is unavailable until a node returns. It does not cover a
whole-cluster outage, the loss of a data directory in place (the snapshot drill restores
into a fresh node; it does not survive a lost volume), or split-brain under a network
partition: the three voters share one Docker network, and killing a container is not a
partition. It runs one Enroute container, so it does not cover Enroute availability; and
it does not run SSO, mail or a CI worker. The merge step proves the lease around the
merge, not a merge through Enroute — that path is covered by unit tests with a fake
Enroute client. The webhook step kills the replica while its HTTP request is open; it
does not kill one in the middle of a store write, because a write is one request and
leaves no half-state to observe.

### The restore drill

`scripts/ha-drill.ts` automates the whole path, and each step can also be run by hand:

1. Snapshot the live store from a replica: `scripts/backup.ts`.
2. Copy the snapshot out of the container (`docker cp`; create the destination
   directory first so the copy is not owned by root and cannot be cleaned up).
3. Start a fresh rqlite node and wait until a write actually lands. Waiting for the
   HTTP port is not enough: a node still electing answers `503`, and a node before its
   first log answers `400 store not open`.
4. Verify and load: `scripts/restore.ts --from <dir> --load <node>`.
5. Start an app against the restored node and read a known repository and issue back
   through the API — `GET /api/v3/repos/OWNER/REPO` and its issue list, with a token
   minted before the snapshot.

**RPO.** A snapshot is one point in time; everything written after it is gone. There is
no WAL shipping, no continuous archiving and no point-in-time recovery, so the recovery
point objective is exactly your snapshot interval. A nightly snapshot means up to a day
of issues, reviews, tokens, merge-queue entries and audit records lost. Take one before
every upgrade and before any operation you would not want to redo by hand.

**RTO.** Start a node, load the snapshot, boot the app. Measured on this host for the
drill's small store: about 3.5 seconds from a verified file to an API that answers, of
which the load itself was milliseconds. It is dominated by database size and disk
speed, not by the app, because migrations on a matching snapshot are a no-op. Add the
time to fetch the snapshot (an S3 download) and to point the proxy or DNS at the new
store.

**What the snapshot does not contain.** Release assets, avatars and run artifacts live
on the app's data volume; their recovery point is the volume backup, not this file. Git
objects and refs live in Enroute's volume with their own procedure. A store restored
without them describes repositories whose code is gone.

**Queues after a restore.** Lease rows are restored as they were written, so a webhook
or merge that was in flight is reclaimed when its lease expires — a delay bounded by
the lease, not a lost job and not a second copy. (Restore a snapshot taken less than a
lease lifetime ago and the delay is the remainder of that lease.) A delivery that settled has
its delivery record; one that did not has none, so the retry is the first settlement
anyone sees. That is why the drill asserts "exactly one success", not "exactly one
request".

## Logs

Structured JSON on stdout: request id, actor, route, status, duration, and the decision
taken by the policy evaluator for anything that was refused. No call site passes a token
or a password to a log line today, and an audit record drops a field whose name looks like
a credential (`src/lib/audit.ts`); the logger itself does not scrub, so a new line that
names a secret would print it.

## Queues

Webhook deliveries, email, and merge-queue entries are tables with leases. A
leased row whose lease expires is reclaimed by another replica, so a dead replica
costs a delay rather than a stuck job. Queue depth and oldest-entry age are the
two numbers worth alerting on.

## Routine checks

- Snapshot restored somewhere, recently enough that you would trust it.
- The uploads volume backed up, and mounted into every replica that serves downloads.
- No queue older than its oldest expected retry.
- Nobody has a token with no expiry (there is no such token; if you see one, it is
  a bug worth reporting).
