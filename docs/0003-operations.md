# 0003 — Operations

- **Status:** living document. Update it when a procedure, a limit or an operator-facing
  default changes.
- **Depends on:** [0001-architecture.md](./0001-architecture.md). The decisions there are
  the authority; this document turns them into procedures.

This is the runbook for a Korrekt deployment: the procedures, in the order an operator
needs them.

## What to back up

Two things hold state, and they must be backed up together:

| State | Where | How |
|---|---|---|
| Review state: repositories metadata, issues, pull requests, reviews, labels, releases, webhooks, merge queue, notifications, revocations | `KORREKT_DATA_DIR` (JSONL + snapshots + release assets) | `bun run backup --out <dir>` |
| Git objects and refs | The Enroute volume | The Enroute backup procedure; do not copy a live volume |

Korrekt's backup refuses to run as a second writer: stop the app first. The
snapshot is flushed before copying, so the archive is a consistent view. The
manifest records the size and SHA-256 of every file.

```sh
docker compose stop app
bun run backup --out /backups/korrekt-$(date +%F)
docker compose start app
```

`bun run backup` needs the same `KORREKT_DATA_DIR` the app uses. In compose
that is the `korrekt-data` volume.

## Restore

Restore only into an empty directory. A restore that merges two stores is
worse than a failed restore, so the script refuses a non-empty target unless
`--force` is given, and it deletes the target when forced.

```sh
docker compose stop app
bun run restore --from /backups/korrekt-2026-11-19 --to /srv/korrekt/data
docker compose start app
```

Every file is verified against the manifest before anything is written. A
changed file produces `checksum mismatch` and a non-zero exit; do not retry
with `--force`.

After restoring:

1. Restore the matching Enroute volume. Review state refers to commit ids, so
   a mismatched Enroute restore produces pull requests whose head cannot be
   found.
2. Start the app and read a repository, an issue and a pull request.
3. Run `bun test` if this is a development checkout. The backup rehearsal is
   part of the suite and does not need the production data.

## Upgrade

Enroute is pinned to the tag in `compose.yaml` (D2) and has no rolling
upgrade. Treat a Korrekt upgrade as a short maintenance window, not a rolling
deployment.

1. Read the changelog and the architecture decisions that changed. The
   vendored protos in `proto/` are part of the contract; if the Enroute tag
   moves, update the protos and the pinned image together.
2. Back up Korrekt state and the Enroute volume, and record the current image
   tags.
3. Stop the app. Do not leave two Korrekt processes pointed at one data
   directory (D7).
4. Pull the new image tag. Never `latest`: it moves and is rebuilt, and a
   `0.x` release can change the storage format.
5. Start once and watch the structured logs for `store corruption`, registry
   failures and hook signature refusals.
6. Smoke test: sign in, read a repository, open an issue, run `gh auth status`
   and `gh repo view`, and push a branch.
7. Keep the old image and backup until the smoke test has passed. There is no
   supported downgrade.

JSONL records are append-only and readers tolerate unknown fields, so a
forward migration is usually unnecessary. A schema change that cannot be
read by the old process is a one-way upgrade; say so in the release notes.

### What has actually been done to this stack

| Step | Storage | Contract |
|---|---|---|
| `0.4.0` → `0.4.1` | In place. 0.4.1 reads what 0.4.0 wrote; no migration, no new volume | Protos identical, no configuration key added or removed |

The 0.4.1 notes promise three things and change nothing we bind to: ledger
membership changes while a replica is down, durability of ledger and object
store file metadata across a crash, and idle CPU that no longer scales with the
number of repositories. The only visible difference is `engine.pending_logs`
on Enroute's own `/status`, which Korrekt does not read.

The hook docs were clarified in the same release without changing behaviour:
`pushOptions` is spelled in camel case in the field table, `force` is computed
only when `pre_receive` is enabled (so `post_receive` alone always sees
`false`), and `post_receive` now documents that it sends its `messages` back to
the client. Korrekt enables all three hooks, so `force` is populated and the
clarification costs nothing.

**The pin moves deliberately, with the protos.** `proto/` is vendored from the
same tag as the image and the two are bumped in one commit; a version skew
between them is a silent decode failure, not an error.

## Deployment profiles

`compose.yaml` runs `enroute dev`: one process doing compute, ledger and storage on a local
directory. That is the right shape for a dev stack and for a single small host, and it is
what Enroute calls its dev profile — a real single-node deployment, not a mock. Everything
else in this repository works against it unchanged.

Enroute supports four profiles from the same binary, and a deployment that outgrows this
one moves along them by config, not by rewriting Korrekt:

| Profile | Shape | When |
|---|---|---|
| `enroute dev` | one process, `--dir`, local storage | What `compose.yaml` runs. A laptop or a single small host |
| `serve` + `[bucket] uri = file:///…` | one process, a directory on the host's disk | A single VPS. Back up the disk; the data is not replicated |
| `serve` + an S3 bucket, ledger + compute nodes | one ledger node, N stateless compute nodes behind a load balancer | Traffic that outgrows one machine |
| Three ledger nodes with an S3 bucket | Raft across three ledgers, compute unchanged | Anything that must not go down |

Two things that expect a single node today: Korrekt is a single writer process (D7), so
`app` is not scaled out — compute scales on Enroute's side. And a multi-ledger deployment
needs Enroute's own placement settings (`[node] zone`, `advertise_url`, `internal_listen`),
which `compose.yaml` does not set because it runs all roles in one container.

Beyond the profile, three facts about the substrate bear on operations:

- **Unreachable objects are never collected.** Enroute's layers are immutable, so a deleted
  branch or a force-pushed history leaves objects behind. Korrekt's retention prunes runs,
  jobs, artifacts and notifications (see above) and nothing prunes Git objects: the Enroute
  volume only grows, and reclaiming space means migrating the repository to a new
  deployment. Size the volume for history, not for the current tree.
- **Two of three ledger replicas down means restoring from volume snapshots.** There is no
  tool that forces the survivors to continue, and point-in-time restore is not shipped. On
  a single-node profile this is simply "restore the volume" (see Restore above).
- **A ledger node is removed by hand** (`enroute members --remove`), and its logs get a new
  replica afterwards. Do it promptly: a repository stops taking writes while two of its
  three ledger nodes are down.

**An off-site copy of Git data.** The backup story above is volume snapshots, which stay on
the same provider. Enroute can also push a repository to another Git host
(`PushToRemote`), which is the copy that survives losing the account as well as the disk.
Korrekt does not call it — push mirrors are a separate decision from the pull mirrors in
D44 — so today that copy is a scheduled `git push --mirror` from a host with a read token,
or Enroute's own call made outside Korrekt. Recorded as an open item in docs/0002.

## Logs and probes

Logs are one JSON object per line by default:

```json
{"time":"2026-11-19T21:00:00.000Z","level":"info","service":"korrekt","message":"pre_receive","repo":"acme/widgets","actor":"octocat","commands":["refs/heads/main"]}
```

`KORREKT_LOG_LEVEL` is `debug`, `info`, `warn` or `error` (default `info`);
`KORREKT_LOG_FORMAT=text` is for a terminal. Do not log hook bodies, tokens,
webhook secrets or OIDC ID tokens; the existing call sites log identifiers and
reasons only.

- `GET /healthz` is liveness and does no I/O.
- `GET /readyz` reports the repository registry and store readiness; a
  non-ready answer is `503` and should be kept out of the load balancer.
- `GET /metrics` is Prometheus text.

## Hooks and pushes

Every hook answer fails closed. A 500 from Korrekt fails the Git request, which
is correct. The two usual causes are a missing signing key (`getHookPublicKey`
returns undefined) and a registry that has not loaded yet; both are logged with
`message` values `hook signing key unavailable` and `repository registry
unavailable`.

The hook endpoint URL in Enroute must equal `ENROUTE_HOOKS_URL` exactly. A
proxy that rewrites the path or authority changes the signature base and every
call becomes a 401.

## Webhooks

A repository owner can add up to 20 webhooks. Deliveries are signed with
HMAC-SHA256 in `X-Hub-Signature-256` when a secret is configured; secrets are
encrypted at rest with a key derived from `KORREKT_SESSION_SECRET`. Rotating
the session secret therefore invalidates stored webhook secrets: re-enter
them after a rotation.

Targets that resolve to loopback or private ranges are refused. Set
`KORREKT_WEBHOOK_ALLOW_PRIVATE=1` only on a host where reaching the private
network is intended. Redirects are not followed.

Deliveries are best effort and do not block the request that caused them. The
last 50 attempts per webhook are kept; inspect and redeliver them from the
repository settings page or the delivery API.

## Sessions and revocation

A browser session carries a `jti`, and the session verifier refuses one that appears in the
revocation bucket — the same list access tokens use. **Settings → Sessions** lists the
recorded browsers and *Sign out everywhere* writes every live `jti` for that account into
that bucket. Nothing else has to be restarted: the next request with a revoked cookie is
treated as signed out. The records themselves are small (`sessions.jsonl`), and an ended
session is marked, never deleted, so the audit trail keeps its shape.

## Email (D37)

`KORREKT_SMTP_URL` is the whole configuration: `smtp://user:pass@relay:587`,
`smtps://relay:465` (implicit TLS), or `smtp://relay:25?starttls=0` to skip STARTTLS. The
envelope sender defaults to the URL's user part; append `?from=` to override it.

- Mail is queued in the `outbox` bucket and drained every `KORREKT_MAIL_INTERVAL` seconds
  (default 15, `0` disables the timer) by the single writer. Restarting the app does not
  lose the queue: a queued record survives in the log and is retried on the next drain.
- A 4xx or a connection failure is retried with backoff to an hour, five attempts. A 5xx
  is recorded as failed and not retried. `/api/v3/admin/mail` lists both, and the admin UI
  links to it.
- **Development:** the stack includes a sink on SMTP 2525 and a viewer at
  <http://localhost:8025>; set `KORREKT_SMTP_URL=smtp://mail:2525`. Outside
  compose, `bun run mail` does the same on loopback and writes `.mail/*.eml`. Port 25 is
  deliberately unused — it needs root, and a workstation's own MTA would swallow the
  message first.
- Recipients must opt in at **Settings → Notifications**, and the address comes from the
  profile row written at first sign-in. If the IdP sends no email claim, email stays off
  for that person rather than guessing `login@localhost`.

**Retention.** The outbox and the audit log both grow without bound by design; each record
is small (a few hundred bytes), and `data/global-snapshot.json` plus the JSONL files are
included in the backup. If a queue grows because the relay is gone, draining stops at the
retry limit and records stop being sent rather than accumulating attempts.

## Branch protection (rehearsed 2026-11-20)

Protection is enforced by `pre_receive`, so it only exists when the hook is enabled — an
`ENROUTE_HOOKS_FLAGS` of `--enable authorize` alone means branch protection is silently
*off*. Check the enroute log line (`hooks authorize, pre_receive, post_receive -> …`) when
installing.

What a live pass confirmed, with the hooks on:

| Case | Result |
|---|---|
| Direct push to `refs/heads/main`, rule `allow_direct_push: false` | refused: "open a pull request" |
| Same branch with `allow_direct_push: true` | allowed |
| `git push --force` on a rule with `block_force` | refused: "force-pushes are refused" |
| `git push origin --delete` on a rule with `block_delete` | refused: "cannot be deleted" |
| Rule on `release*`, first push creating `release/1.0` | **allowed** — a create has no history to overwrite |
| Second push to `release/1.0` (now matched by the pattern) | refused |
| Rule on `feature/prot-test` set through `PUT …/branches/feature%2Fprot-test/protection` | stored and enforced |

The `release*` case is worth knowing: creating a branch is always allowed, because refusing
creates would make a protected prefix un-creatable; the rule bites from the second push.
The REST path cannot express a pattern containing `/` (it needs `%2A`), so slash patterns
are created through the settings page, which posts the pattern in a form body.

## Group webhooks (D42)

A group hook is stored globally (`group-webhooks.jsonl`) with its deliveries
(`group-webhook-deliveries.jsonl`), because it has no repository to be scoped to. The
delivery log keeps the last fifty per hook, same as a repository hook, and carries the same
signature, `x-github-event` and `x-github-delivery` headers — so a receiver written for
repository hooks works unchanged.

Two operator notes:

- The `KORREKT_WEBHOOK_ALLOW_PRIVATE` opt-in described under **Webhooks** applies here
  unchanged: a group hook that resolves to loopback or a private range is refused unless it
  is set.
- Deleting a hook deletes its deliveries, so the log never outlives the subscription.

## Merge queue

The queue is in-process and serialized, and it resumes queued entries at
startup. It rechecks the head, the base tip and the protection rules directly
before each merge. An entry whose head moved fails with `The head branch
changed while queued`; enqueue it again after review.

Exactly one Korrekt process may run (D7). Two processes would have two queues
and two JSONL writers, and the store's writer lock is a deliberate refusal,
not a cluster coordinator.

## Mirrors (D44)

A repository can pull-mirror an upstream from the repository settings. The fetch runs on
the writer's clock, once per configured interval, one at a time; a ref Enroute rejects is
recorded with its message and the other refs still land. While a mirror is set the
repository is **read-only for clients** — a push is refused and the refusal names the
upstream, because the next fetch would otherwise rewind the branch and delete the commit
with no record of where it went.

A mirror whose upstream calls its default branch something other than the repository's own
starts with HEAD pointing at a ref that does not exist, which makes `git clone` warn and
check nothing out. Korrekt adopts `main` or `master` when the fetch brought one, and — since
Enroute reads a default branch only when it creates a repository — recreates the repository
once with that branch and fetches again. That costs one full fetch, and it is safe because a
mirrored repository has nothing in it a client put there.

Upstream credentials live on the repository record, which lives in the data directory and
is therefore inside the backup. They are never returned by the API: `has_credentials` is
the only signal that one is stored, and an empty credential field in the settings form
leaves the stored one alone. A repository whose upstream cannot be reached keeps its last
good refs and records the error, so a stale mirror says so instead of looking current.

## Forks (D46)

`gh repo fork` creates a repository under the caller and fills it before the request answers:
Korrekt asks Enroute to fetch the parent from this deployment's own Git listener,
`http://enroute:8080/<parent>.git`, using a credential minted for that one copy — D43's
runner claim for the parent, valid for fifteen minutes, refused on every write and every REST
route, never stored and never logged. The clone that follows `gh repo fork --clone` therefore
has history.

Two settings make it work and both are visible when it does not:

- `KORREKT_GIT_URL` is where Enroute's Git listener answers for the app (`http://enroute:8080`
  in compose). The public URL is not usable — it is the proxy, and `*.localhost` resolves to
  loopback inside a container.
- Enroute must allow the fetch, because it dials a private address over plain HTTP:
  `git.allow_private_remotes = true`. `enroute dev` — what `compose.yaml` runs — writes that
  key into the configuration it generates, and there is no flag or environment variable that
  sets it separately. A `serve` deployment must set it in its own `[git]` table, exactly as
  it must for mirroring a private upstream (D44).

Without either, the fork is created and the copy fails: the request answers 502, names the
fork as empty, and repeats the cause Enroute gave. Nothing is left behind that claims
history — the refs are unchanged, so the fork stays empty until the copy succeeds. Asking for
the fork again finishes it, and that retry is allowed only while the fork has no refs: the
fetch makes refs *match* the parent, so it must never run over a branch its owner has pushed.

A fork copies refs only. Issues, labels, milestones, hooks and review state stay with the
parent; a fork starts with none of them.

## Pipelines and runners (D38, D39, D41)

Runs, jobs and log chunks live under the repository's data directory
(`<data>/<owner>/<repo>/runs/<run-id>/`), so they are covered by the same backup as
everything else. A job's log is capped at 4 MiB; the run page shows the tail of each job.

The forge never executes build code. A worker leases one job, runs it in a container on its
own Docker socket, and reports the result. Nothing needs to be installed on the forge host
for CI to work — if workers are unreachable, runs stay queued and the checks they would
report stay missing, which **blocks** a required check rather than passing it.

```sh
docker compose up -d runner    # one long-lived worker
KORREKT_URL=… KORREKT_TOKEN=… KORREKT_RUNNER_REPO=owner/repo bun run runner --ephemeral
```

Artifacts live beside the logs, under `<data>/<owner>/<repo>/runs/<run-id>/artifacts/`, so
they are in the same backup as everything else.

### Retention

One pass an hour, from the writer's timer — never from a request path, because a pruner
that throws must not fail a push. `KORREKT_RETENTION_INTERVAL` (3600 seconds) sets the
cadence; the rest are floors:

| Variable | Default | What it keeps |
|---|---|---|
| `KORREKT_RUN_RETENTION_COUNT` | 100 | the newest N runs per repository |
| `KORREKT_RUN_RETENTION_DAYS` | 30 | runs created within this many days |
| `KORREKT_ARTIFACT_RETENTION_DAYS` | 30 | artifact bytes; the record stays with its expiry date |
| `KORREKT_NOTIFICATION_RETENTION_DAYS` | 90 | already-read notification threads |

A run survives if it is among the newest N **or** newer than the day floor, so `0` disables
a floor rather than deleting everything: `KORREKT_RUN_RETENTION_DAYS=0` means "keep only
the newest N". A `queued` or `running` run, or any run with a live job, is never touched.
Removing a run also removes its job records, its artifact records and its directory in the
same pass, so the directory cannot drift from the store, and deleting a repository removes
its directory after its metadata.

The pass logs one line per run with the counts, so "the data volume stopped growing" has an
answer in the container log. Artifacts used to be pruned only when a run was created, which
meant a quiet repository kept them forever; the timer fixes that.

`POST /admin/maintenance` (administrators only) runs this pass and the job reaper
immediately and returns both reports. It is the same code the timers call, so it is the
pass and not a rehearsal — useful after lowering a floor, or to confirm the settings in
`/admin` are the ones in effect.

Notes for operating it:

- **Leases are 120 seconds and renewed every 30.** A worker that dies mid-job is detected
  on the next lease request: the job is re-queued, up to three attempts, then failed with
  `no worker reported within the lease`. Nothing has to be done by hand.
- **A worker's token is an ordinary write token.** Rotate it like any credential; scoped
  runner registration is not implemented yet, so give a worker the narrowest token that
  can write the repositories it serves.
- **The Docker socket mount is root-equivalent.** Keep it in the runner container only.
  On a shared host, run workers on ephemeral machines instead — one machine per job, which
  is what `--ephemeral` exists for.
- **Scaling out** is `--ephemeral` plus whatever starts machines: an ASG with a
  one-job-per-instance launch template, an ECS/K8s job, or a cron that tops up workers.
  Korrekt has no cloud driver and does not want one.
- **Interrupted runs.** Restarting Korrekt does not lose runs; restarting a runner leaves
  its leases to expire. A run whose jobs are all reaped rolls up to `failure` and the
  checks say so.
