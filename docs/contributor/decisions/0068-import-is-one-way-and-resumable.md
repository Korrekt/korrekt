# 0068 — Import is admin-run, one-way and resumable

- **Status:** Accepted
- **Date:** 2026-11-23

## Context

A forge that cannot ingest an existing instance is a new forge, not a replacement.
People arrive with years of issues, pulls, reviews, labels and milestones, and asking
them to start over is asking them not to switch.

Three things make an importer dangerous in a way an ordinary API route is not:

- It creates many records from a source Korrekt does not trust for identity.
- It is long-running, so it will be interrupted and run again.
- The source has people Korrekt may never have seen, and guessing which local
  account they are would attribute somebody else's words to the wrong person.

Mirrors ([0048](0048-mirrors.md)) are not an answer. A mirror keeps Git refs equal and
carries no review state, and a two-way relationship needs updates and deletes, which is
a different product from an import.

## Decision

Import is a **CLI an administrator runs** (`bun scripts/import.ts`), not a route and not
a background timer. It is **one-way**: the source is read, Korrekt is written, and the
source is never written back. There is no live relationship afterwards; an import that
needs to run again is a new run, not a sync.

The binding rules below are what the implementation may not trade away.

1. **One-way and non-destructive.** Import never overwrites a record that already
   exists. A run that finds a target issue, label, milestone, pull or release already
   present reports it and leaves it alone — even when the source has changed since. A
   repository that already exists is used as-is; its metadata is not rewritten. The one
   addition is an asset an interrupted run did not finish: it is appended to the release
   this import wrote, under the source asset's derived id. That completes the same
   imported record; it never changes a field the source supplied.
2. **Every imported record is keyed by its source id.** The ledger is
   `(source base URL, source object type, source id)`. The base is the source
   repository's own URL — `https://host/owner/name` — not the API root: Forgejo ids are
   per repository, so two repositories on one instance would otherwise share the key
   `(api root, issue, 42)`. Before writing a record the importer asks the ledger; after
   writing it records the target it created. A second run therefore **resumes**: it skips
   what is already imported and continues with whatever an interrupted run had not
   reached. This is the only thing that makes a rerun safe, so it is not optional
   bookkeeping.
3. **A dry run writes nothing.** `--dry-run` reads the source and the ledger, and prints
   what would be created, what is already imported, and which authors cannot be mapped.
   It creates no repository, no record and no ledger row.
4. **Authors are mapped explicitly, or the record is skipped.** A source login maps to a
   Korrekt login only through `--users map.json`. There is no fallback by login, by
   email or by display name: the source API usually hides the address, and a same-looking
   login can be a different person. An unmapped author is reported with the records they
   appear on, and those records are not imported. Nothing is attributed to an account
   the operator did not name. A mapped login with no account here is reported but not
   refused: the record names it, and the profile resolves when that person signs in.
5. **The target owner must already exist.** Before writing anything — in a dry run too —
   the importer looks the owner up as an account and as a group and refuses a name that is
   neither. Creating a repository under a name no one holds produces a repository nobody
   can see except a site administrator, and the operator would learn that after the
   import rather than before it.

## What the importer carries

Repository metadata — description, visibility, homepage, topics and archived flag —
Git refs (`refs/heads/` and `refs/tags/` via Enroute's `FetchFromRemote`), labels,
milestones, issues, issue and pull conversation comments, pulls (head/base,
open/closed/merged, draft, labels, assignees, milestone), reviews, review comments and
releases with their assets and bytes. A completed fetch is its own ledger row, so a
rerun does not move refs again: by then somebody may have pushed here, and rewinding
them would be a mirror's behaviour, not an import's. A fetch that failed has no row and
is retried.

Source creation, update, close, submission and publication times are preserved, as are
the source issue, pull and milestone numbers so that `#12` in a body still refers to the
same thing. A release keeps its draft and prerelease flags; a draft has no publication
time here, because nothing published it.

Nothing in the Git wire protocol is implemented here. Enroute performs the fetch
(`0058`, D44) and the importer passes the source URL, a credential and two ref prefixes.
That fetch runs no hooks, so the import is an administrative write by construction: the
CLI is its only caller, and no client request can trigger one.

## Author mapping

`--users` is a JSON object of source login to Korrekt login:

```json
{ "alice": "alice", "old-bob": "robert" }
```

Keys are matched case-insensitively. Values must be non-empty Korrekt logins; the map is
not validated against the store because a login is what the record carries and a
person's account may be created later by their first sign-in.

An imported actor has the mapped login and a subject namespaced by the source
repository URL and the source login. That subject says plainly that the record came
from elsewhere and is not the subject this deployment's identity provider issues; a
local session never matches it, and the review gate compares logins, not subjects.

## Limitations, stated rather than papered over

- **Source-shaped only.** The client speaks the GitHub-compatible `/api/v1` surface that
  Forgejo and Gitea expose, and the same routes on GitHub (`/api/v3` on Enterprise,
  `api.github.com`). GitLab's API is not implemented ([0043](0043-no-gitlab-api.md)).
- **No email matching.** Forgejo and GitHub do not reliably expose an author's address,
  so the importer does not pretend to know it. The dry run's unmapped-author list is
  the map you have to write.
- **Not carried:** forks, wikis, packages, CI history, avatars, organisations and
  teams (and their membership and roles), webhooks (and their secrets and delivery
  history), stars, watches, notifications, reactions, saved replies, issue and pull
  subscriptions, and LFS objects (0019). A repository that depends on LFS needs a
  different migration. A release asset the source will not serve — forbidden to the
  token, or larger than one transfer allows — is reported per asset; the release lands
  without it and a later run retries it.
- **Object format is Enroute's default.** The repository is created without naming an
  object format, so it takes the deployment's default (SHA-1 unless configured). A
  SHA-256 source is refused by the fetch rather than converted; converting hashes is not
  something an importer can do honestly.
- **Cross-repository pull heads** are recorded as they were (`headRepo` names the
  source repository), but Korrekt has no forks (0049), so that head cannot be read
  here and the pull's diff is unavailable. A head branch deleted at the source is the
  same shape of gap: the record has a commit id, the object was never fetched.
  Same-repository pulls whose branches still exist are complete.
- **Imported approvals count as reviews.** The merge gate reads reviews, so an
  approval imported on an **open** pull can satisfy a requirement if its commit still
  matches the head. That is what preserving the review means; an operator who does not
  want it should close the pull before importing, or require a fresh review afterwards.
- **The source moving on is not followed.** The ledger records the source's
  `updated_at`, so a rerun can report that a record changed upstream, but rule 1 says
  the imported copy stays. Import is a copy taken once, not a subscription.
- **Numbers are preserved.** Importing into a repository that already has records can
  collide; the collision is reported and the existing record is kept. A fresh repository
  is the intended target.
- **Protection is Korrekt's default, not the source's.** A repository this run creates
  gets the same trunk protection as one created through the API. Copying the source's
  rules would require a translation between two different models, and a wrong
  translation is a policy hole; the operator reviews protection after the import.
- **Every imported record is audited in the same transaction (0038).** The action is
  `import.record`, naming the source base, its object type and id, and the target; a
  repository creation is `import.repository`. The ledger is what makes a rerun skip a
  source object, but it is not a substitute for the audit log: an import is one
  administrative action that performs many mutations, and exempting it would be the one
  place a successful mutation had no record.

## Consequences (extended 2026-11-25: access, teams and hooks)

The import also carries what makes the repository reachable and monitored: the owning
group with `--create-owner`, the teams that can use it, per-user collaborators
([0077](0077-collaborators-are-per-repository.md)) and repository webhooks. Mapped logins
only, never overwritten, and a hook arrives without its secret because neither product
returns one.

## Consequences

- Interrupting a run is safe. The next run starts by constructing the set of source ids
  already in the ledger and skips them.
- Releases and assets are ledgered separately. A rerun reads two small rows and fetches
  no bytes again; an asset that landed before the run stopped is found at the path its
  derived id names and resumed rather than downloaded again. Because the id is derived
  from the source id rather than random, the file and the ledger agree across runs.
- An interrupted release is completed by appending the missing asset to the record this
  import wrote. A release that changed at the source since it was imported is reported
  and left alone instead, so the repair cannot become a silent update.
- Asset bytes live on the data volume beside the ones the release API uploads, so a
  backup, restore and download path need no special case. The cost is that a large
  release is large: the volume must hold the Git objects and the assets together.
- A record written but not yet ledgered (a crash between the two writes) is found on the
  next run as an existing target record: it is reported, not overwritten, and not
  duplicated.
- The ledger makes an import auditable after the fact without reading JSONL logs, and
  lets an operator answer "where did this issue come from?" for any imported record.
- The author map is operator input, re-read each run. Nothing about the mapping needs a
  table, so `0007` adds only the ledger.
- The ledger holds exactly one target per source object, because the task of an import is
  to bring one source repository into one Korrekt repository. Importing that same source
  into a second target would find every record already in the ledger; that needs a fresh
  ledger, not a second row under the same key.
