# 0002 — Roadmap

- **Status:** living document. Updated when a phase closes or scope changes.
- **Depends on:** [0001-architecture.md](./0001-architecture.md). Decisions D1–D45 are
  binding; this document only orders the work.

## What "done" means

Korrekt should be something you would install instead of Forgejo for a small team, and it
should feel like GitHub while doing it. Concretely, that means a person can:

1. Sign in with the team's identity provider.
2. Create a repository and push to it over HTTPS.
3. Browse the code, commits and diffs in a browser.
4. Open an issue, and close it.
5. Open a pull request from a branch, discuss it, and merge it.
6. Protect a branch so the above cannot be bypassed.
7. Do all of it from `gh` and from VS Code as well as from the browser.

Everything below is in service of those seven sentences.

## Where things stand

| Area | Status |
|---|---|
| Git over HTTPS, authenticated | **works** |
| Hook signature verification | **works** |
| Access tokens (CLI and browser, with revocation) | **works** |
| `authorize`: who may read/write, including repo existence | **works** |
| Browser sessions, OIDC sign-in and development login | **works** |
| REST tier 1 and repository browsing | **works** |
| GraphQL for `gh repo`, `gh issue` and `gh pr` | **works** for the commands listed below |
| Notifications, search, releases, webhooks, operations | **works** |

`docs/phase-0-1-checklist.md` holds the step-by-step record of Phase 0–1, with the items
still owed left unticked.

## Feature parity — Forgejo as the reference

Marked: ✅ done · 🔨 in progress · ⬜ planned · ⚠️ divergence · ❔ undecided

### Transport and identity

| Feature | Status |
|---|---|
| Git over HTTPS | ✅ |
| Git over SSH | ⚠️ excluded by decision (D1, D20) |
| Personal access tokens | ✅ mintable and revocable from the CLI and the UI |
| OIDC / SSO sign-in | ✅ authorization code flow with PKCE, state and nonce; unverified addresses refused; RP-initiated logout; split-horizon discovery via `KORREKT_OIDC_INTERNAL_URL`; silent renew not yet implemented; a real development provider ships in `dev/idp` |
| 2FA | ⚠️ delegated to the IdP |
| Anonymous read of public repos | ✅ read and clone without a token; private repositories stay claims-only (D31) |

### Repositories

| Feature | Status |
|---|---|
| Create / rename / delete | 🔨 create and delete work; rename is unsupported by Enroute |
| Visibility (public / private) | ✅ |
| Tree and file browsing | ✅ |
| Commit history and diffs | ✅ history, changed files, unified diff, `.diff`/`.patch` |
| Branches and tags | ✅ create, delete (with a confirmation page that names the protection rules), a default/protected mark, and a compare view with "Compare & pull request" |
| Releases | ✅ notes and binary assets |
| Git LFS | ⚠️ excluded by decision (D20) |
| Mirroring | ✅ pull mirror on a timer from the repository settings, read-only for clients so a push is refused with the upstream named (D44); push mirroring is a separate decision |
| Off-site copy of Git data | ⬜ Enroute's `PushToRemote` can copy a repository to another host, which is the copy that survives losing the provider as well as the disk; Korrekt does not call it yet, so the runbook documents a scheduled `git push --mirror` instead |
| Webhooks | ✅ signed deliveries, delivery log and redelivery; on a repository or on a group, so a group with many repositories needs one hook (D42) |

### Collaboration

| Feature | Status |
|---|---|
| Issues | ✅ conversation, labels, assignees, milestones |
| Issue board | ✅ dense list with reporter, assignee, milestone, comments and bookmarkable filters by reporter, assignee, label and milestone; plus a **group-wide board** at `/groups/<group>/issues` with a repository column and filters by repository, assignee and label |
| Groups and teams | ✅ one-level groups; teams with members, maintainers and settings (D32); per-group membership source: IdP claims or a roster managed in Korrekt, so it works with no IdP and with one that sends no groups (D36) |
| Labels, milestones, assignees | ✅ labels and assignees on issues; milestones with per-milestone progress, close and reopen |
| Pull requests | ✅ |
| Reviews and approvals | ✅ approve, request changes, comment; reviewers requested by person or team |
| Merge strategies (merge / squash / rebase) | ⚠️ squash only (D21) |
| Merge queue | ✅ serialized, revalidates before each merge |
| Notifications | ✅ in-app list and mark-read, plus opt-in email per reason through any SMTP relay, queued and retried (D37) |
| Stars, watches | ✅ star and watch from the repository header; counts in REST and GraphQL |
| Search | ✅ repositories, issues, pull requests, users and bounded code search; one qualifier grammar shared by REST and GraphQL, so `gh status` and the API agree |

### Policy

| Feature | Status |
|---|---|
| Branch protection | ✅ settings UI, REST shape and `pre_receive` enforcement |
| Refuse force-push and delete | ✅ `pre_receive` |
| Required reviews before merge | ✅ enforced at merge and configured in the settings UI |
| Check runs, commit statuses, required status checks | ✅ REST and GraphQL, enforced by the single merge gate — including GraphQL merges, which used to skip the checks (D38) |
| Team review requirements | ✅ "N approvals from Team A **and** Team B", additive, no paid tier (D33) |
| Push rules per repository | 🔨 protection patterns by refname or prefix; no separate rule engine |

### Pipelines

| Feature | Status |
|---|---|
| Pipeline format | ✅ `.korrekt/ci.yml` read from the commit under test; unknown keys refused by name (D39) |
| Runs, jobs, leases | ✅ lease with heartbeat, re-queue on expiry up to three attempts, roll-up per run (D41) |
| Runner | ✅ `bun run runner` (Docker, `--ephemeral` for one job per machine), `docker compose up -d runner` |
| Triggers | ✅ a branch push and a merge start a run; manual runs, and `gh run rerun` |
| Checks | ✅ one check run per finished job, so required checks gate the merge (D38) |
| Artifacts | ✅ a successful job zips what `artifacts:` names and uploads it; downloadable from the run page and with `gh run download` |
| Retention | ✅ one hourly pass prunes runs, job records, artifacts, read notifications and a deleted repository's directory (docs/0003) |
| Cancelling a run | ✅ `gh run cancel` and a Cancel button stop a queued or running run; a cancelled job accepts the worker's late report without resurrecting the run |
| A queue nobody polls | ✅ a reaper timer fails a job no worker leased within an hour, so a required check gets a definite answer instead of hanging |
| Scoped runner credential | ✅ a worker holds a token naming one repository; it reads that repository and leases its jobs, cannot push, and is refused everywhere else (D43) |
| Runner self-registration | ⬜ a credential is minted by an administrator and handed over; there is no enrolment handshake |
| Forks | ✅ `gh repo fork` records the parent and fills the fork with the parent's branches and tags before it answers, by fetching from this deployment's own Git listener with a credential minted for that copy (D46); a pull request may have a head in another repository, and a push to that head moves the pull. Issues, labels and review state stay with the parent |
| Cross-repository checks | ⬜ a `pull_request` run for a cross-repository head is refused rather than run in the wrong repository (docs/0006) |
| Merging a cross-repository head | ⬜ refused today with the head repository named. The substrate has the pieces: fetch that one ref from the fork's listener (a prefix naming a single ref, which needs `git.allow_private_remotes`), squash-merge inside the parent, then delete the temporary ref — cleanly done only with a decision about the transient ref's visibility |
| `pull_request` runs | ✅ a pipeline declaring `on: [pull_request]` builds the proposed head on open and on every push to it; the previous run is cancelled first, so the older check cannot overwrite the newer |
| Caching, concurrency groups | ⬜ |
| `.github/workflows` | ⚠️ not executed by the forge; a client may translate them (D39) |

### API and integrations

| Feature | Status |
|---|---|
| REST `/api/v3` (tier 1) | ✅ |
| GraphQL `/api/graphql` (tier 2) | ✅ repositories, issues, pull requests, releases, labels, organisations, search and mutations, with `gh`'s own captured queries as the tests; `statusCheckRollup` reports the real check runs, `teams` remains shaped-and-empty because team review requests are not modelled |
| `gh` authentication and repo commands | ✅ auth status, repo list, repo view, topics and homepage; issue delete and lock and commit search verified live against the reference `gh` ([0005](./0005-gh-cli-compatibility.md)) |
| `gh run` | ✅ list, view, view --job, rerun, `--log` and `--log-failed` |
| `gh pr` / `gh issue`, VS Code PR extension | 🔨 the core `gh` commands work; the per-command matrix and the gaps are in [0005-gh-cli-compatibility.md](./0005-gh-cli-compatibility.md); VS Code extension not yet verified |

### Web UI

| Feature | Status |
|---|---|
| GitHub-like shell: header, tabs, navigation | ✅ |
| Repository list and landing pages | ✅ the landing page is the repository: a ref picker over branches and tags, the head commit, the file tree, then the README (D48); the list is a ruled ledger, not a stack of cards |
| File browser, blame | ✅ file browser and bounded blame |
| Commit list and diff views | ✅ commit list, changed files and inline unified diff |
| Issue list and issue page | ✅ |
| Pull request conversation, files, reviews and merge box | ✅ the merge rail is sticky so it cannot scroll away; `/pull/:n/files` renders the real diff per file, and says the diff is unreadable rather than empty when the head lives in another repository |
| Settings pages | ✅ user settings (profile with avatar upload, emails with verification, sessions with sign-out-everywhere, notifications, appearance, tokens); project settings split into General (description, website, topics, visibility), Branches, Webhooks and a Danger zone; group settings with avatar, roster, membership source and deletion |
| Profile depth | ✅ real follower/following counters with follow/unfollow, a `login/login` profile README, and account export (account deletion refuses while you are a group's last admin) |

### Operations

| Feature | Status |
|---|---|
| Backup and restore | ✅ checksummed CLI with a rehearsed restore |
| Admin surface | ✅ status, repositories, token revocations and the audit log |
| Audit log | ✅ append-only records for sign-in, tokens, repository, protection, review, merge, group, team and webhook actions; filtered views at `/admin/audit` and `/groups/:group/audit`; CSV export (D35) |
| Observability (logs, metrics) | ✅ metrics, readiness and structured JSON logs |
| Upgrade path | ⚠️ Enroute has no rolling upgrade; pin and migrate; procedure in `docs/0003-operations.md` |

## Phases

Each phase ends with something demonstrable. Phases may be reordered, but the dependencies
between them are real.

### Phase 1 — Hooks and identity *(landed)*

- 1.1–1.3 landed: signature verification, tokens, `authorize`.
- **1.4** REST tier 1: `/user`, `/meta`, `/rate_limit`, `/repos/{owner}/{repo}`,
  `/repos/…/contents/…`, `/repos/…/git/{refs,commits,trees,blobs}`.
- **1.5** `gh auth login` and `gh repo list` work.

*Exit:* `gh` authenticates and lists repositories; `git clone` works with a token.

### Phase 2 — The Enroute API client, and repositories that exist

- gRPC spike on `node:http2` (D16): unary call, status trailers, deadline.
- `ListRepositories`, `CreateRepository`, `DeleteRepository`, `ListRefs`.
- Repository registry wired into `authorize`, closing D10: unknown keys answer
  `DENIAL_NOT_FOUND`, and a push can no longer mint a repository.
- Repository creation and deletion as API operations.

*Exit:* repositories are created deliberately, not as a side effect of a push.

### Phase 3 — Browsing

- REST endpoints for tree, blob, commits, diff, branches, tags.
- The first GitHub-like UI: repository page, file browser, commit list, diff view.

*Exit:* a person can read a repository in the browser without a Git client.

### Phase 4 — Issues *(landed)*

- Data model for issues, comments, labels, milestones.
- **Decision point: D7's escape hatch.** This is where JSONL is most likely to be replaced
  by `bun:sqlite`, because issue lists want filtering, sorting and pagination. The trigger
  has not fired: issue pages still read the projection directly.
- REST endpoints, then the issue list and issue pages.

*Exit:* an issue can be opened, commented on and closed, from the UI and from `gh issue
create` (REST path).

### Phase 5 — Pull requests *(landed; squash only)*

- Data model for pull requests, reviews, review comments.
- Create from a branch; conversation and diff views.
- Merge by **pushing a merge commit** (D11), never `UpdateRefs`.
- `pre_receive` refuses direct pushes to protected branches with a legible reason.

*Exit:* a change lands through a pull request, and direct pushes to `main` are refused.

### Phase 6 — Policy *(landed, including the merge queue)*

- Branch protection rules: required reviews, no force-push, no delete.
- Merge queue, following Enroute's documented pattern.
- Per-repository push rules.

*Exit:* the rules in the UI are the rules enforced on push.

### Phase 7 — GraphQL (tier 2)

- Executor plus a hand-written schema subset for repositories, pull requests, issues and
  reviews.
- `gh pr` and `gh issue` work; the VS Code pull-request extension works.

*Exit:* the browser and `gh pr` do the same things through different protocols.

### Phase 8 — Product surface *(landed; groups and teams are stored, access stays claims)*

- ~~Orgs and teams~~: settled by D32 — stored groups and teams, one level, claims still
  decide access.
- Notifications, search (including code), releases and webhooks.

### Phase 9 — Operations *(landed)*

- Admin surface, backup and restore with a tested rehearsal, metrics, structured logs and
  the upgrade procedure.

### Phase 10 — Pipelines *(landed: forge side and the runner)*

- `.korrekt/ci.yml`, runs and jobs, leases with heartbeats and a reaper, a Docker worker
  with `--ephemeral`, and a check run per job so required checks gate the merge.
- Runs start on a push and on a merge; a job writes its check when it finishes.
- Still open: caching, concurrency groups, a runner registration handshake, and
  `.github/workflows` execution by a client (D39).

## The engine

Enroute stays upstream and pinned (D47). Nothing in this repository vendors or patches it,
so the engine question is a replacement question, and the interface it has to satisfy is
one file with fifteen methods. If Enroute's `0.x` contract churn starts costing more than it
saves, the candidates in order are: a patch series against the pinned tag, then plain `git`
behind `git-http-backend`, then Gitaly for server-side merge and housekeeping.

## Known divergences from Forgejo

These are not bugs; they are consequences of the substrate, and they belong in the README
so nobody discovers them by surprise.

| Divergence | Cause | Mitigation |
|---|---|---|
| No SSH clone | By decision (D1, D20): Enroute serves smart HTTP only | Documented; reopening needs a new decision |
| No Git LFS | By decision (D20): Enroute has no LFS | Documented; reopening needs a new decision |
| No `.github/workflows` execution | D39: GitHub Actions is an expression language and an action marketplace, not a schema | `.korrekt/ci.yml` is the native format; a client may translate or execute workflows (docs/0006-ci.md) |
| No GitLab API or `glab` | D40: one compatibility surface | GitHub REST, GraphQL and `gh` are the promise |
| No wiki, no package registry | D45: each is a separate product with its own storage and clients | Run one beside Korrekt and link it |
| No rolling upgrade | Enroute requires all nodes on one release | Pin versions; migrate by copying repos |
| Single writer process | D7's JSONL projection | SQLite escape hatch; no horizontal scaling yet |

## Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Enroute is `0.x`; contract and storage format can change | Forced migrations | Pin the tag; isolate every call in one module; upgrade deliberately |
| Hand-rolled gRPC (D16) | Bugs in framing or trailers | Spike early; test against the real container, not a mock |
| GraphQL schema drift in `gh` | Tier 2 breaks on a new `gh` release | Pin the GHES version emulated; keep the schema subset small and tested |
| Scope: Forgejo parity is large | Never reaching "done" | Phases are independently useful; each ends demonstrable |
| Single writer process | Cannot scale out | Accepted until the SQLite boundary is real |

## How work is recorded

- A decision goes in `0001-architecture.md` with its consequences, not in a commit message
  alone.
- A phase's detailed steps go in a checklist with acceptance criteria, the way
  `phase-0-1-checklist.md` does.
- This document is updated when a phase closes or scope changes. If it disagrees with the
  code, the code is right and this document is stale.
