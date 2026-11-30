# Roadmap

Two questions this page answers: _is Korrekt a replacement for what I run now?_ and
_can I use it today?_

## Status

Implemented and tested (over 1,000 tests, 8 opt-in integration skips, `bun check` clean),
on the rqlite store required by [0007](./decisions/0007-persistence-rqlite.md). It boots
against a real cluster, applies migrations 1–14, and serves the documentation below.
`docker compose up -d` is the development environment, and a saved file shows up in the
tab you already have open ([0066](./decisions/0066-development-loop.md)); a release is one
container ([0116](./decisions/0116-one-image-is-the-deployment.md)).

| Area                                                                                    | State                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Git over HTTPS, authorize hook                                                          | implemented                                                                                                                                                                                                                                                                                                                                                                     |
| REST `/api/v3`                                                                          | implemented: repos, issues, pulls, labels, teams, notifications, search, releases, protection, approvals, proposals, admin, mirror, identity                                                                                                                                                                                                                                    |
| GraphQL subset                                                                          | implemented, grown from captured `gh` traffic                                                                                                                                                                                                                                                                                                                                   |
| Issues, pull requests, reviews                                                          | implemented                                                                                                                                                                                                                                                                                                                                                                     |
| Check runs, statuses, merge gate                                                        | implemented; one gate shared by REST, GraphQL and the queue                                                                                                                                                                                                                                                                                                                     |
| Approvals: floor, fallback, stacking path rules, "Approving as", a request-changes hold | implemented                                                                                                                                                                                                                                                                                                                                                                     |
| rqlite store, migrations, snapshots, strong reads                                       | implemented                                                                                                                                                                                                                                                                                                                                                                     |
| Uploads: avatars, release assets, run artifacts, files on an issue or a comment         | implemented; the bucket when one is configured, the data volume otherwise (0024), and the ledger is a list on the record that owns it (0095, 0099)                                                                                                                                                                                                                              |
| Search                                                                                  | FTS5 for repositories, issues and pulls: a trigram candidate index (0070); qualifier-only queries still scan                                                                                                                                                                                                                                                                    |
| Issue console across repositories, pull-request dashboard                               | implemented: `/issues` is the console over every repository you can read, with a live record pane (0112), and the board draws that same projection as seven status columns in the console's records pane, with `/board` as the full-bleed page of the same wall (0114); `/pulls` is the personal dashboard — review requested, created, mentioned — with the same search parser |
| Home                                                                                    | yes (0106): the radar — activity across every repository you can read                                                                                                                                                                                                                                                                                                           |
| Performance at an imported volume                                                       | measured, with the method and the remaining bounds in [performance.md](./performance.md)                                                                                                                                                                                                                                                                                        |
| Replicas, leases, restore, store failover                                               | drilled against containers: three replicas, a killed lease holder, a settled-once webhook, a snapshot read back through the API, and a three-voter store whose leader is killed (election 0.9–2.2 s, writes continue)                                                                                                                                                           |
| Proposal branches (no forks)                                                            | implemented: push policy, draft PR per branch, quotas, lifecycle                                                                                                                                                                                                                                                                                                                |
| CI: pipelines, runner, per-job capabilities, OIDC for jobs                              | implemented; per-repository CI push policy enforced in `pre_receive`                                                                                                                                                                                                                                                                                                            |
| Delivery: webhook queue, email outbox, push mirrors                                     | implemented                                                                                                                                                                                                                                                                                                                                                                     |
| Identity: OIDC, passkeys, one-time codes                                                | implemented, including the sign-in page and the console page that adds providers and mints one-time codes. **No LDAP or SAML**                                                                                                                                                                                                                                                  |
| Personal access tokens: list, per-row revoke, last used                                 | implemented as registry rows (0067); runner tokens and CI capabilities stay signed claims                                                                                                                                                                                                                                                                                       |
| Token scopes and API budgets                                                            | implemented (0069): six enforced scopes on REST, GraphQL and Git; store-backed counters and real `X-RateLimit-*` headers                                                                                                                                                                                                                                                        |
| Audit                                                                                   | fail closed, and the record lands in the same transaction as the mutation for review state and credentials; identity events are ordered before the credential is issued (0038)                                                                                                                                                                                                  |
| Documentation site at `/docs`                                                           | implemented                                                                                                                                                                                                                                                                                                                                                                     |
| Pages UI for every API surface                                                          | implemented: repositories, issues, pulls, reviews, approvals, proposals, CI, releases, settings, security, admin                                                                                                                                                                                                                                                                |
| Import from Forgejo/GitHub                                                              | implemented as a one-way CLI: dry run, explicit author map, resumable ledger, refs via Enroute's `FetchFromRemote` (0068)                                                                                                                                                                                                                                                       |

## What is owed

Nothing. The queue was emptied by Boards
([0085](./decisions/0085-a-board-is-a-strip-of-columns.md)), commit signature verification
([0086](./decisions/0086-signatures-are-verified.md)), blocking
([0087](./decisions/0087-a-block-hides-one-person.md)) and organisation boards
([0088](./decisions/0088-an-organisation-may-own-a-board.md)), in that order: the first from
the queue, the rest from the owner's list of what parity still meant. The owner's close
reading of the console's facts rail on 2026-11-25 returned two items, both now closed: the
Linked rule ([0090](./decisions/0090-a-reference-is-drawn-only-when-it-resolves.md)) and the
spacing holes ([0091](./decisions/0091-a-nudge-is-two-pixels.md)).

What is left is not a queue but three lists below: **Replacing GitLab and a tracker like
Plane, Linear or Kaneo**, which names what was taken from that class and what differs;
**Divergences**, which are decisions with a reason; and **Not planned**, which are features
this product does not want. An item moves from any of them into a real queue only when the
owner says so; everything else in those lists is a candidate, not a promise.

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

| Capability                                                      | Korrekt                                                                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| HTTPS Git                                                       | yes                                                                                                  |
| SSH Git                                                         | no, by decision                                                                                      |
| Git LFS                                                         | no, by decision                                                                                      |
| Repositories, branches, tags, blame, diffs, source archives     | yes                                                                                                  |
| Issues, labels, milestones, assignees                           | yes                                                                                                  |
| Files on an issue or a comment                                  | yes (0095, 0099)                                                                                     |
| Pull requests, reviews, review requests, review threads         | yes; a thread resolves, a comment may name a range, and a branch may require them closed (0100–0102) |
| Closing keywords close on merge                                 | yes (0078)                                                                                           |
| Squash merge                                                    | yes                                                                                                  |
| Merge commit, rebase merge                                      | no, by decision                                                                                      |
| Forks                                                           | no, by decision — proposal branches instead                                                          |
| Branch protection, required reviews                             | yes, richer than GitHub                                                                              |
| Code owners                                                     | approval rules per path instead                                                                      |
| CI: checks and statuses                                         | yes                                                                                                  |
| CI: pipeline runner                                             | yes, own format                                                                                      |
| GitHub Actions                                                  | no, by decision                                                                                      |
| Releases and assets                                             | yes                                                                                                  |
| Notifications                                                   | in-app, email opt-in; assignments, review requests, state changes and mentions (0105)                |
| Reactions on issues, pulls and comments                         | yes (0081)                                                                                           |
| Atom feeds (repository, person, timeline)                       | yes (0084)                                                                                           |
| Issue dependencies (blocked by / blocking)                      | yes, across repositories (0082, 0110)                                                                |
| Issue and pull request templates                                | yes (0083), GitHub paths only                                                                        |
| Boards (projects)                                               | yes (0085, 0088): repository and organisation                                                        |
| Commit signature verification (GPG, SSH)                        | yes (0086), RSA and Ed25519                                                                          |
| Blocking a person                                               | yes (0087), private and one-directional                                                              |
| Webhooks                                                        | repository and organisation                                                                          |
| Search                                                          | issues, pulls, repositories; code by scan                                                            |
| Organisations, teams                                            | yes                                                                                                  |
| SSO (OIDC), passkeys, one-time codes                            | yes; no LDAP or SAML                                                                                 |
| Custom roles                                                    | no, fixed GitHub roles                                                                               |
| Wiki, registry, pages, discussions, gists, sponsors, codespaces | no, by decision                                                                                      |
| Mirroring                                                       | pull and push                                                                                        |
| Import from Forgejo or GitHub                                   | yes, one-way CLI (0068)                                                                              |

## Replacing GitLab and a tracker like Plane, Linear or Kaneo

GitLab is a DevOps platform with a forge inside it; Plane, Linear and Kaneo are fast issue
trackers. Korrekt is a forge with an issue tracker and a small CI. The tracker target is the
simple-tracker class, **not JIRA**: a small fixed record, simple states, a board and a fast
list, without per-issue security, custom fields, a workflow engine or JQL. Those are
refused in [Not planned](#not-planned), not deferred.

**Not a drop-in replacement for GitLab.** It is ready for the Git-forge, merge-request and
simple-issue-tracking core; it is not ready for the platform halves, and these are the gaps
that are hard stops for a given team.

### GitLab

Ready today for a team that uses GitLab as HTTPS Git, merge requests, issues and a light CI:
branches, tags, blame, diffs and archives; reviews with threads that resolve, reply and name
a range, and a branch that may require them closed; a proposed edit applied as one commit
([0100](./decisions/0100-a-review-thread-is-a-conversation.md),
[0101](./decisions/0101-a-comment-may-name-a-range.md),
[0102](./decisions/0102-a-protection-may-require-resolved-threads.md),
[0103](./decisions/0103-a-suggestion-is-read-then-applied.md)); required approvals, a merge
queue and squash merge; labels, milestones, assignees, comments, reactions and dependencies;
checks and statuses gating a merge through Korrekt's own runner; webhooks, notifications that
name a person ([0105](./decisions/0105-a-mention-notifies.md)) and release assets.

Not ready if the team depends on:

- **SSH, Git LFS, forks, merge commits or rebase merges.** Each is a decision
  ([0019](./decisions/0019-no-ssh-no-lfs.md), [0049](./decisions/0049-no-forks.md),
  [0020](./decisions/0020-squash-only.md)); proposal branches replace forks.
- **GitLab CI and the rest of the platform.** `.gitlab-ci.yml` is not read — the runner
  takes `.korrekt/ci.yml` — and there is no container or package registry, Pages, wiki,
  snippets, environments/deployments, security scanning, compliance or analytics. Scoped
  boards, iterations and burnup/burndown are not here either: a board is a strip of columns.
- **Custom roles, LDAP or SAML.** Roles are fixed by decision; SSO is OIDC only
  ([Not planned](#not-planned)).

### Plane, Linear and Kaneo

Ready today for the list-and-board core: issues with labels, milestones, assignees,
comments, reactions, dependencies, a priority, a start date and a due date
([0094](./decisions/0094-priority-and-dates-are-fields.md)), subtasks as normal issues with
one direct parent ([0093](./decisions/0093-a-subtask-is-a-normal-issue.md)) and files on an
issue or a comment ([0095](./decisions/0095-an-attachment-is-stored-like-a-release-asset.md),
[0099](./decisions/0099-a-comment-carries-its-files.md)); a board of
columns over issues and pulls, owned by a repository or an organisation
([0085](./decisions/0085-a-board-is-a-strip-of-columns.md),
[0088](./decisions/0088-an-organisation-may-own-a-board.md)); live updates on the issue and pull
consoles and a board ([0096](./decisions/0096-a-change-feed-is-a-store-watermark.md),
[0098](./decisions/0098-the-feed-is-the-repositorys.md)); search qualifiers,
a personal dashboard, Atom feeds, webhooks and optional email; audit, repository-level
access and SSO.

The last gap is delivered: **four views of the same list — Board, Backlog, Issues and
Gantt — in one switcher over the existing filters**
([0097](./decisions/0097-a-view-is-a-projection-of-the-list.md)). A view is a URL
(`?view=board|backlog|issues|gantt`, `issues` the default), so it is shareable and composes
with labels, assignees and milestones; opening one writes nothing. A calendar is not one
of the four: the Gantt is the tracker's single time axis.

Not in the chosen subset (differences, not promises):

- configurable workflow states; Korrekt's stage is one fixed ladder of five words on the issue
- cycles and analytics
- custom fields, custom roles and time tracking; JIRA's data model is refused
- duplicate/related relation types; dependencies are blocked-by/blocking plus the subtask
  parent
- an importer for these products (see [Not planned](#not-planned))

### JIRA is not the target

If you are on JIRA, the enterprise half — per-issue security, custom fields, issue types, a
configurable workflow engine, JQL, reports, LDAP/SAML, service management — is refused, not
deferred (see [Not planned](#not-planned)); only the simple tracker core above is the target.

### All of them

The API is GitHub's shape, not GitLab's, Plane's, Linear's, Kaneo's or JIRA's
([0009](./decisions/0009-ghes-presentation.md)); scripts, CI integrations, automation and
webhook receivers written for those products need the API or a rewrite.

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
- **A cross-repository reference is drawn only when the viewer may read the target.** The
  links endpoint resolves the target repository with the same access evaluator as every
  route, and omits an inaccessible one entirely, so a name with no facts never appears
  ([0090](./decisions/0090-a-reference-is-drawn-only-when-it-resolves.md)). GitHub also
  places a cross-reference in the target's timeline; Korrekt records no such event (0071).
- **There is no self-registration.** An account is created by an identity-provider
  sign-in that asserts a verified email, or by an administrator who hands over a
  one-time code ([0079](./decisions/0079-an-account-is-created-by-an-administrator.md)).
  Nothing emailed can prove an address (0074), so an open signup would let anyone claim
  an unclaimed login; a deployment that wants one needs an approval step, which is a
  decision of its own.
- **No LDAP and no SAML.** SSO is OIDC ([0003](./decisions/0003-identity.md),
  [0092](./decisions/0092-no-ldap-no-saml.md)). A deployment that needs a directory bind or
  SAML assertions bridges them to OIDC; this product does not grow a second identity
  authority.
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

The tracker target is the Plane/Linear/Kaneo class, not JIRA. These are refused, not
deferred:

- **Per-issue security levels.** Access is the repository's visibility ladder and its
  grants; an issue has no ACL of its own.
- **Custom fields, issue types and a configurable workflow engine.** An issue has a fixed
  shape and simple states; a state is not a user-defined transition graph.
- **JQL, report builders and enterprise dashboards.** Search is GitHub-style qualifiers and
  the dashboard is personal.
- **No LDAP and no SAML.** SSO is OIDC only ([0003](./decisions/0003-identity.md),
  [0092](./decisions/0092-no-ldap-no-saml.md)); neither a directory bind nor SAML assertions
  are planned.
- **JIRA service management, SLAs and email-in.** Email is outbound only.
- **No importer for GitLab, JIRA, Plane, Linear or Kaneo.** The one-way CLI covers Forgejo
  and GitHub ([0068](./decisions/0068-import-is-one-way-and-resumable.md)); migration from
  the other products is out of scope.

Nothing on this page is a promise with a date. Decisions are recorded in
`docs/contributor/decisions/`; a change of direction is a new decision, not a silent addition.
