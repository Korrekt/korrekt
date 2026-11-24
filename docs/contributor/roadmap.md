# Roadmap

Two questions this page answers: _is Korrekt a replacement for what I run now?_ and
_can I use it today?_

## Status

Implemented and tested (over 900 tests, 8 opt-in integration skips, `bun check` clean), on
the rqlite store required by [0007](./decisions/0007-persistence-rqlite.md). The
application boots against a real cluster, applies migrations 1–12, and serves the
documentation below. `docker compose up -d` is the development environment, and a
saved file shows up in the tab you already have open
([0066](./decisions/0066-development-loop.md)).

| Area                                                            | State                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git over HTTPS, authorize hook                                  | implemented                                                                                                                                                                                                           |
| REST `/api/v3`                                                  | implemented: repos, issues, pulls, labels, teams, notifications, search, releases, protection, approvals, proposals, admin, mirror, identity                                                                          |
| GraphQL subset                                                  | implemented, grown from captured `gh` traffic                                                                                                                                                                         |
| Issues, pull requests, reviews                                  | implemented                                                                                                                                                                                                           |
| Check runs, statuses, merge gate                                | implemented; one gate shared by REST, GraphQL and the queue                                                                                                                                                           |
| Approvals: floor, fallback, stacking path rules, "Approving as" | implemented                                                                                                                                                                                                           |
| rqlite store, migrations, snapshots, strong reads               | implemented                                                                                                                                                                                                           |
| Uploads: avatars, release assets, run artifacts                 | implemented on the data volume. Object storage (0024) is **not** implemented: the volume is stateful and every replica that serves a download must mount it                                                           |
| Search                                                          | FTS5 for repositories, issues and pulls: a trigram candidate index (0070); qualifier-only queries still scan                                                                                                          |
| Performance at an imported volume                               | measured, with the method and the remaining bounds in [performance.md](./performance.md)                                                                                                                              |
| Replicas, leases, restore, store failover                       | drilled against containers: three replicas, a killed lease holder, a settled-once webhook, a snapshot read back through the API, and a three-voter store whose leader is killed (election 0.9–2.2 s, writes continue) |
| Proposal branches (no forks)                                    | implemented: push policy, draft PR per branch, quotas, lifecycle                                                                                                                                                      |
| CI: pipelines, runner, per-job capabilities, OIDC for jobs      | implemented; per-repository CI push policy enforced in `pre_receive`                                                                                                                                                  |
| Delivery: webhook queue, email outbox, push mirrors             | implemented                                                                                                                                                                                                           |
| Identity: passkeys, several providers, one-time codes           | implemented, including the sign-in page and the console page that adds providers and mints one-time codes                                                                                                             |
| Personal access tokens: list, per-row revoke, last used         | implemented as registry rows (0067); runner tokens and CI capabilities stay signed claims                                                                                                                             |
| Token scopes and API budgets                                    | implemented (0069): six enforced scopes on REST, GraphQL and Git; store-backed counters and real `X-RateLimit-*` headers                                                                                              |
| Audit                                                           | fail closed, and the record lands in the same transaction as the mutation for review state and credentials; identity events are ordered before the credential is issued (0038)                                        |
| Documentation site at `/docs`                                   | implemented                                                                                                                                                                                                           |
| Pages UI for every API surface                                  | implemented: repositories, issues, pulls, reviews, approvals, proposals, CI, releases, settings, security, admin                                                                                                      |
| Import from Forgejo/GitHub                                      | implemented as a one-way CLI: dry run, explicit author map, resumable ledger, refs via Enroute's `FetchFromRemote` (0068)                                                                                             |

## What is owed

The queue, in the order it is worth doing. Each entry names where the behaviour lives and
what has to exist before it can change; the _reason_ it is not done is in
[Divergences](#divergences-stated-plainly) or the decision record named here. An item
leaves this list in the commit that closes it — not before, and not in a separate one.

1. **A `changes_requested` review blocks a merge.** Today it is recorded, exported and
   drawn, and the gate counts approvals only (`src/policy/approvals.ts`). A forge whose
   promise is review will not merge through a hold. Needs a decision on what clears the
   hold: GitHub's rule is a later approval, or a push that dismisses it.
2. **A repository created under a person is readable by that person.** _Found by pushing
   this checkout to the dev instance._ `POST /user/repos` makes the key's owner a login,
   but the default visibility is `organisation`, which reads "members of the owning
   group" ([0073](./decisions/0073-visibility-is-a-four-rung-ladder.md)) — and a login is
   not a group, so the creator cannot read their own repository unless they are an
   instance admin. Either a user-owned repository defaults to a rung that names the owner
   (`private`, with the owner granted), or the ladder learns that the owning account is a
   member. A policy change, so it needs a decision, not a patch.
3. **Uploads in object storage.** [0024](./decisions/0024-file-storage.md) decided S3 and
   the code still writes under `KORREKT_DATA_DIR` — `avatarDir()`, `assetsDir()`,
   `runDir()` in `src/store/sql-store.ts` — so the data volume is stateful and every
   replica must mount it. The largest item here: signing v4, multipart, presigning, and a
   migration for files already on disk.
4. **Import parity.** [0068](./decisions/0068-import-is-one-way-and-resumable.md) carries
   Git history, issues, pulls, comments, labels, milestones, reviews and releases. It does
   not carry organisations, teams, collaborators or webhooks (`docs/admin/import.md`),
   which is what a Forgejo migrator notices first.
5. **Closing keywords.** `fixes #12` is a link, not an action
   ([0071](./decisions/0071-linked-is-recorded-not-scanned.md)): merging does not close
   the issue. Needs a decision, because a merge-time mutation has an ordering problem the
   link table does not have.
6. **Local signup.** `accounts.selfRegistration` is validated and read by nothing, so a
   deployment with no identity provider cannot make an account at all
   (`src/identity/service.ts`). [0074](./decisions/0074-no-credential-by-email.md) left it
   open on purpose.
7. **The HA drill's four uncovered failures.** Two-voter loss, a whole-cluster outage, a
   lost volume and a network partition are named as not covered in
   `docs/admin/operations.md` and `tests/ha-live.test.ts`. Measure them or scope them out
   in that file; either answer is fine, silence is not.
8. **`/admin/diagnostics` has no page.** The route answers the schema version, corruption,
   lease queues and store status (`src/api/v3/admin.ts`); nothing renders it.

Two **design calls** wait for a mock rather than a fix, and both are recorded as deliberate
in [`design/QA.md`](./design/QA.md): the console's right-hand facts rail repeats the left
rail and the tabs, and the filter strip opens above the control that toggles it.

**Deferred by agreement:** QR approval for a second device. A code minted by a signed-in
device covers the same ground; a QR would need a match code and the requesting browser
named on the approval page, or it becomes approval phishing.

## Phases

1. **Foundations** — compose stack, hooks verified against the published vector,
   tokens, sessions, repositories, the `authorize` hook.
2. **REST tier** — repositories, issues, pull requests, reviews, labels, teams.
3. **GraphQL tier** — what `gh` asks for, captured and implemented.
4. **The web interface** — server-rendered pages over the same API.
5. **Policy** — protection, approvals, checks, merge queue, audit.
6. **CI** — pipeline format, scheduler, runner, job capabilities, OIDC.
7. **Collaboration** — proposal branches, notifications, webhooks, mirrors.
8. **Operations** — backups, restores, upgrades, metrics, documentation site.

## Parity

Compared with Forgejo and GitHub, because those are what people migrate from.

| Capability                                                      | Korrekt                                     |
| --------------------------------------------------------------- | ------------------------------------------- |
| HTTPS Git                                                       | yes                                         |
| SSH Git                                                         | no, by decision                             |
| Git LFS                                                         | no, by decision                             |
| Repositories, branches, tags, blame, diffs                      | yes                                         |
| Issues, labels, milestones, assignees                           | yes                                         |
| Pull requests, reviews, review requests                         | yes                                         |
| Squash merge                                                    | yes                                         |
| Merge commit, rebase merge                                      | no, by decision                             |
| Forks                                                           | no, by decision — proposal branches instead |
| Branch protection, required reviews                             | yes, richer than GitHub                     |
| Code owners                                                     | approval rules per path instead             |
| CI: checks and statuses                                         | yes                                         |
| CI: pipeline runner                                             | yes, own format                             |
| GitHub Actions                                                  | no, by decision                             |
| Releases and assets                                             | yes                                         |
| Notifications                                                   | in-app, email opt-in                        |
| Webhooks                                                        | repository and organisation                 |
| Search                                                          | issues, pulls, repositories; code by scan   |
| Organisations, teams                                            | yes                                         |
| SSO (OIDC), passkeys, one-time codes                            | yes                                         |
| Custom roles                                                    | no, fixed GitHub roles                      |
| Wiki, registry, pages, discussions, gists, sponsors, codespaces | no, by decision                             |
| Mirroring                                                       | pull and push                               |
| Import from Forgejo or GitHub                                   | yes, one-way CLI (0068)                     |

## Divergences, stated plainly

- **No SSH transport.** `git@` does not exist here.
- **No Git LFS.** A repository that needs it needs different software.
- **No forks.** Contributions arrive as proposal branches inside one repository.
- **Squash only.** Merge commits and rebase merges cannot be produced on this
  substrate, and pretending otherwise would lose review fidelity. The repository
  settings say so: `allow_squash_merge` is the one merge flag that is true, and the
  merge-commit message fields describe a method no route offers.
- **Pull sizes and commit counts are measured, or null.** `additions`, `deletions`,
  `changed_files` and `commits` are written together when a pull's head moves, so a list
  answers them from the record. A pull whose head lives in another repository — or one
  written before that behaviour — has nothing to report and answers `null`, not `0`: a
  client cannot tell "no changes" from "not computed".
  `bun scripts/backfill-pull-stats.ts` fills old records after an upgrade.
- **Commit counts are bounded at 300 commits.** Counting and listing a pull's own commits
  reads three pages of a hundred from the head, stopping at the merge base; that is the
  same bound `GET /pulls/:n/commits` has always had. A longer pull answers `null` for
  `commits` over REST (and the backfill leaves it unmeasured) rather than reporting the
  cap as a total; over GraphQL its `commits.totalCount` is what was walked, because that
  field cannot answer `null`.
- **Checks are Korrekt runs, not GitHub Actions workflows.** A check run's
  `checkSuite.workflowRun` is `null`, so `gh` prints an empty workflow name: there is no
  workflow, and naming one would describe a thing that never ran. A job that is queued is
  a `QUEUED` check from the moment the run is created, and a job whose prerequisite did not
  succeed is settled as `SKIPPED` rather than left pending under a run that is already
  failed.
- **No custom roles.** Clients project fixed roles; a custom role would have to be
  rounded down, and rounding has a wrong direction.
- **Four visibility levels.** `organisation` is reported as `private` over the API
  because GitHub has no fourth level.
- **Uploads sit on the data volume, not in object storage.** [0024](./decisions/0024-file-storage.md)
  decided they should be S3 objects so that a replica owns nothing; the code still
  writes avatars, release assets and run artifacts under `KORREKT_DATA_DIR`. Until that
  is implemented, the volume is the third stateful thing beside the store and Enroute's
  objects, and a multi-host deployment has to share or replicate it. The published
  documentation says so instead of describing the intended shape.
- **Request changes is a record, not a gate.** A `changes_requested` review is stored,
  exported over REST and GraphQL and shown in the conversation, but the merge gate counts
  approvals only (`src/policy/approvals.ts`). GitHub blocks on it. Making it block here
  needs a decision about what clears it — the author's next approval, any new push, or an
  explicit dismissal — so the published documentation describes what happens today.
- **Closing keywords are text, not actions.** `fixes #12` becomes a link because a
  reference is recorded when the body is written (0071); merging the pull request does
  not close the issue. GitHub's closing grammar would need a merge-time mutation with
  its own failure mode, and until it exists the published documentation says to close
  the issue explicitly.
- **There is no local signup.** An account is created by an identity-provider sign-in
  that asserts a verified email; passkeys and one-time codes prove an account that
  exists. The stored `accounts.selfRegistration` flag is validated and read by nothing.
- **QR approval is not implemented.** [0003](./decisions/0003-identity.md) promised two ways
  to sign in on a second device; the user-generated code is one of them and QR approval is
  the other. A code from a signed-in device covers the same ground with no camera, so the
  QR is polish rather than a gap — and if it is built, it needs a match code and the
  requesting browser named on the approval page, or it becomes approval phishing.
- **No credential is ever emailed.** There is no emailed sign-in code and no emailed
  recovery code (0074). A one-time code is minted by a device that is signed in, or by
  an administrator, and handed over out of band; a mailbox takeover therefore cannot
  become an account takeover.

## Not planned

Nothing on this page is a promise with a date. Decisions are recorded in
`docs/contributor/decisions/`; a change of direction is a new decision, not a silent addition.
