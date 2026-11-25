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

| Area                                                                                    | State                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git over HTTPS, authorize hook                                                          | implemented                                                                                                                                                                                                           |
| REST `/api/v3`                                                                          | implemented: repos, issues, pulls, labels, teams, notifications, search, releases, protection, approvals, proposals, admin, mirror, identity                                                                          |
| GraphQL subset                                                                          | implemented, grown from captured `gh` traffic                                                                                                                                                                         |
| Issues, pull requests, reviews                                                          | implemented                                                                                                                                                                                                           |
| Check runs, statuses, merge gate                                                        | implemented; one gate shared by REST, GraphQL and the queue                                                                                                                                                           |
| Approvals: floor, fallback, stacking path rules, "Approving as", a request-changes hold | implemented                                                                                                                                                                                                           |
| rqlite store, migrations, snapshots, strong reads                                       | implemented                                                                                                                                                                                                           |
| Uploads: avatars, release assets, run artifacts                                         | implemented on the data volume. Object storage (0024) is **not** implemented: the volume is stateful and every replica that serves a download must mount it                                                           |
| Search                                                                                  | FTS5 for repositories, issues and pulls: a trigram candidate index (0070); qualifier-only queries still scan                                                                                                          |
| Performance at an imported volume                                                       | measured, with the method and the remaining bounds in [performance.md](./performance.md)                                                                                                                              |
| Replicas, leases, restore, store failover                                               | drilled against containers: three replicas, a killed lease holder, a settled-once webhook, a snapshot read back through the API, and a three-voter store whose leader is killed (election 0.9–2.2 s, writes continue) |
| Proposal branches (no forks)                                                            | implemented: push policy, draft PR per branch, quotas, lifecycle                                                                                                                                                      |
| CI: pipelines, runner, per-job capabilities, OIDC for jobs                              | implemented; per-repository CI push policy enforced in `pre_receive`                                                                                                                                                  |
| Delivery: webhook queue, email outbox, push mirrors                                     | implemented                                                                                                                                                                                                           |
| Identity: passkeys, several providers, one-time codes                                   | implemented, including the sign-in page and the console page that adds providers and mints one-time codes                                                                                                             |
| Personal access tokens: list, per-row revoke, last used                                 | implemented as registry rows (0067); runner tokens and CI capabilities stay signed claims                                                                                                                             |
| Token scopes and API budgets                                                            | implemented (0069): six enforced scopes on REST, GraphQL and Git; store-backed counters and real `X-RateLimit-*` headers                                                                                              |
| Audit                                                                                   | fail closed, and the record lands in the same transaction as the mutation for review state and credentials; identity events are ordered before the credential is issued (0038)                                        |
| Documentation site at `/docs`                                                           | implemented                                                                                                                                                                                                           |
| Pages UI for every API surface                                                          | implemented: repositories, issues, pulls, reviews, approvals, proposals, CI, releases, settings, security, admin                                                                                                      |
| Import from Forgejo/GitHub                                                              | implemented as a one-way CLI: dry run, explicit author map, resumable ledger, refs via Enroute's `FetchFromRemote` (0068)                                                                                             |

## What is owed

The queue, in the order it is worth doing. Each entry names where the behaviour lives and
what has to exist before it can change; the _reason_ it is not done is in
[Divergences](#divergences-stated-plainly) or the decision record named here. An item
leaves this list in the commit that closes it — not before, and not in a separate one.

1. **Linked names a record this repository never read.** The fact row in
   `src/web/console/linked.tsx` draws a cross-repository reference as the name the author
   wrote — `other/repo#9`, with no title and no state — because [0071](./decisions/0071-linked-is-recorded-not-scanned.md)
   says never to read another repository. The owner has rejected that: a reference the
   console cannot resolve must not appear at all, which is what GitHub's own sidebar does.
   Needs a record superseding 0071's cross-repository clause, the filter in the pane, a
   decision on whether `GET /repos/:owner/:repo/issues/:number/links` keeps answering rows
   the pane will not draw, a test that an unresolvable reference draws no row, and the mock's
   Linked row moved with it.

2. **The spacing scale has holes.** Twenty-two `margin`/`padding` declarations in
   [`design/framework.css`](./design/framework.css) write literal pixels where the scale
   has no step: pill and inline-code padding (`0 10px`, `2px 6px`, `2px 5px`), two-pixel
   icon and checkbox nudges (`.list__icon`, `.feed__item svg`, `.stat__d`,
   `.confirm__stays svg`, `.check-row input`), `6px` on `.rail-title`, `8px … 2px` on the
   rail's scoped labels, and the `40px` offset in `.search input` that clears the icon.
   Each belongs to one component, so each needs its mock before it moves; the scale may
   need a two-pixel step, or the components may need to snap to `--s1`.

The queue was emptied by Boards ([0085](./decisions/0085-a-board-is-a-strip-of-columns.md)),
commit signature verification ([0086](./decisions/0086-signatures-are-verified.md)), blocking
([0087](./decisions/0087-a-block-hides-one-person.md)) and organisation boards
([0088](./decisions/0088-an-organisation-may-own-a-board.md)), in that order: the first from
the queue, the rest from the owner's list of what parity still meant. The two items above
came back from the owner on 2026-11-25, after the console's facts rail was read closely.

What is left is not a queue but two lists below: **Divergences**, which are decisions with a
reason, and **Not planned**, which are features this product does not want. An item moves
from either into a real queue only when the owner says so.

The two **design calls** recorded in [`design/QA.md`](./design/QA.md) have been decided: the
console's right-hand facts rail stays as the mock draws it, and the filter strip now opens
below the control that toggles it, with the mock and the product moved together. Neither is
waiting for a mock.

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

| Capability                                                      | Korrekt                                       |
| --------------------------------------------------------------- | --------------------------------------------- |
| HTTPS Git                                                       | yes                                           |
| SSH Git                                                         | no, by decision                               |
| Git LFS                                                         | no, by decision                               |
| Repositories, branches, tags, blame, diffs, source archives     | yes                                           |
| Issues, labels, milestones, assignees                           | yes                                           |
| Pull requests, reviews, review requests                         | yes                                           |
| Squash merge                                                    | yes                                           |
| Merge commit, rebase merge                                      | no, by decision                               |
| Forks                                                           | no, by decision — proposal branches instead   |
| Branch protection, required reviews                             | yes, richer than GitHub                       |
| Code owners                                                     | approval rules per path instead               |
| CI: checks and statuses                                         | yes                                           |
| CI: pipeline runner                                             | yes, own format                               |
| GitHub Actions                                                  | no, by decision                               |
| Releases and assets                                             | yes                                           |
| Notifications                                                   | in-app, email opt-in                          |
| Reactions on issues, pulls and comments                         | yes (0081)                                    |
| Atom feeds (repository, person, timeline)                       | yes (0084)                                    |
| Issue dependencies (blocked by / blocking)                      | yes (0082)                                    |
| Issue and pull request templates                                | yes (0083), GitHub paths only                 |
| Boards (projects)                                               | yes (0085, 0088): repository and organisation |
| Commit signature verification (GPG, SSH)                        | yes (0086), RSA and Ed25519                   |
| Blocking a person                                               | yes (0087), private and one-directional       |
| Webhooks                                                        | repository and organisation                   |
| Search                                                          | issues, pulls, repositories; code by scan     |
| Organisations, teams                                            | yes                                           |
| SSO (OIDC), passkeys, one-time codes                            | yes                                           |
| Custom roles                                                    | no, fixed GitHub roles                        |
| Wiki, registry, pages, discussions, gists, sponsors, codespaces | no, by decision                               |
| Mirroring                                                       | pull and push                                 |
| Import from Forgejo or GitHub                                   | yes, one-way CLI (0068)                       |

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
- **Boards belong to a repository or an organisation, never a person.** [0085](./decisions/0085-a-board-is-a-strip-of-columns.md)
  and [0088](./decisions/0088-an-organisation-may-own-a-board.md) give a board one owner and
  one kind of card: an issue or a pull request in a repository. GitHub's projects are owned
  by a user, span whatever the viewer can see, and carry free-form cards that are not issues;
  a personal board and a free-form card each need a rule this store does not have, so
  `has_projects` is honest about a smaller thing than GitHub's.
- **No custom roles.** Clients project fixed roles; a custom role would have to be
  rounded down, and rounding has a wrong direction.
- **Four visibility levels.** `organisation` is reported as `private` over the API
  because GitHub has no fourth level.
- **Uploads and logs are objects when a bucket is configured.** Avatars, release assets,
  run artifacts and job-log chunks all live in Korrekt's bucket
  ([0024](./decisions/0024-file-storage.md)), so no replica owns file state. A deployment
  with no bucket keeps them on the data volume, which is the single-node shape; the
  published documentation says which is in force.
- **Request changes is a gate where a review is required.** A `changes_requested` review
  blocks the merge when the pull has a review requirement, and is shown without blocking
  where it has none; the reviewer's later approval or a maintainer's dismissal lifts it
  ([0076](./decisions/0076-a-hold-blocks-a-merge.md)). A push does not lift it, because
  the floor's approvals survive a push.
- **Closing keywords are text, not actions.** `fixes #12` becomes a link because a
  reference is recorded when the body is written (0071); merging the pull request does
  not close the issue. GitHub's closing grammar would need a merge-time mutation with
  its own failure mode, and until it exists the published documentation says to close
  the issue explicitly.
- **There is no self-registration.** An account is created by an identity-provider
  sign-in that asserts a verified email, or by an administrator who hands over a
  one-time code ([0079](./decisions/0079-an-account-is-created-by-an-administrator.md)).
  Nothing emailed can prove an address (0074), so an open signup would let anyone claim
  an unclaimed login; a deployment that wants one needs an approval step, which is a
  decision of its own.
- **No time tracking, custom emoji or saved searches.** Each is a small Forgejo feature
  with its own storage and page. They are dropped by the owner's decision, not deferred:
  the value is low enough that they are not on the queue at all.
- **A block hides, and does not moderate.** [0087](./decisions/0087-a-block-hides-one-person.md):
  a block refuses follows and takes that person out of the blocker's timeline, and nothing
  else. Their issues, comments and commits stay where they are and everyone else still sees
  them — removing a person is the group role, the repository role and the audit record.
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
