# Importing from Forgejo or GitHub

Korrekt can ingest an existing repository — its Git history, repository metadata,
labels, milestones, issues, pull requests, comments, reviews, releases and their
assets — from a Forgejo, Gitea or GitHub instance. With the owner's permission it also
creates the owning group, and it carries the access that goes with the repository: its
teams and their repository grants, per-user collaborators, and repository webhooks. Import is **one-way**: the source is
only read. There is no ongoing relationship afterwards, and no live sync.

The whole design is recorded in
[0068](../contributor/decisions/0068-import-is-one-way-and-resumable.md). This page
is how to run it.

> Import runs as a command against the deployment's store, not from the web
> interface. It is an administrator action.

## What you need

- The source URL and a token that can read the repository (API and Git).
- A Korrekt repository name to import into, usually the same `owner/name`. A fresh
  repository is the intended target: imported issues and pulls keep their source
  numbers.
- An owner that already exists here as a person or a group, or `--create-owner` so the
  import creates the group from the source organisation. The importer refuses a name
  that is neither, before writing anything, because a repository under a name no
  account holds is invisible to everyone but an instance administrator. Create the
  account or group first, pass `--owner` with one that exists, or ask for the group to be
  created.
- A JSON file mapping source logins to Korrekt logins. Without an entry, a record
  whose author is unmapped is **not imported**. Korrekt never guesses who a source
  login is; a same-looking login can be a different person, and the source APIs do
  not reliably tell us an author's email address.

## Run a dry run first

```sh
docker compose exec -T app bun scripts/import.ts \
  --from https://git.example.com \
  --token "$SOURCE_TOKEN" \
  --repository acme/widgets \
  --dry-run
```

`--from` accepts:

| You pass                                                | The client uses                  |
| ------------------------------------------------------- | -------------------------------- |
| `https://git.example.com` (Forgejo/Gitea web URL)       | `https://git.example.com/api/v1` |
| `https://git.example.com/api/v1`                        | as given                         |
| `https://github.example.com/api/v3` (GitHub Enterprise) | as given                         |
| `https://github.com/owner/name` (public GitHub)         | `https://api.github.com`         |
| `https://api.github.com`                                | as given                         |

`--token` can be omitted when `KORREKT_IMPORT_TOKEN` is set. Prefer the environment
variable on a shared host: a token in argv is visible in the process list.

The Git fetch uses basic auth with `x-access-token` as the username and the token as the
password, which is what GitHub expects. A Forgejo instance may want the token owner's
login instead: pass `--git-user <login>`. The API import does not depend on this; only
the Git fetch does.

The dry run reads the source and prints what it would create, what is already
imported, and every source login with no entry in the map:

```
Source:     acme/widgets at https://git.example.com/api/v1
Target:     acme/widgets
Repository: would-create

Records:
  label           would import 4, 0 already, 0 skipped, 0 failed
  issue           would import 312, 0 already, 17 skipped, 0 failed
  ...

Would create (523):
  label "bug"
  milestone "v1"
  issue #41
  ...
  … and 423 more

Unmapped source logins (3 logins, 17 references):
  old-bob — 9 (issue #41, comment 88 on issue #41, …)
  ...
  Add them to --users; their records were not attributed to anyone else.

Mapped logins with no account yet (2): alice, bob
  Their records were imported; each profile resolves when that person signs in.

Dry run: nothing was written.
```

It creates no repository, no record and no ledger row.

## Write the author map

`--users` is a JSON object of **source login** to **Korrekt login**. Keys are matched
case-insensitively.

```json
{
  "alice": "alice",
  "old-bob": "robert",
  "ci-bot": "buildbot"
}
```

An imported record carries the mapped login and a subject namespaced by the source
repository URL and the source login. That subject makes it visible that the record came
from elsewhere; it is not the subject your identity provider issues.

Records whose author has no entry are reported and skipped — they are not written
against a placeholder account, and they are not in the ledger, so a later run with a
better map will import them.

A mapped login that has no account here yet is **not** refused: people may legitimately
create their account after the import. The dry run lists those logins separately from
the unmapped ones, and the records are imported under the mapped login. The profile
resolves once that person signs in.

## Run the import

```sh
docker compose exec -T app bun scripts/import.ts \
  --from https://git.example.com \
  --token "$SOURCE_TOKEN" \
  --repository acme/widgets \
  --users authors.json
```

Add `--owner someone-else` to import into a different Korrekt owner than the source's.
The repository name is kept. Add `--create-owner` when the source owner is an
organisation and this deployment has no group by that name.

What it does, in order:

1. Creates the Korrekt repository with the source's default branch, visibility,
   description, homepage, topics and archived flag. An existing repository is used
   as-is; none of its metadata is rewritten.
2. Fetches `refs/heads/` and `refs/tags/` through Enroute's `FetchFromRemote`. Korrekt
   does not speak the Git protocol itself. The fetch happens only when the import
   created the repository: importing into a repository that was already here never
   moves its refs.
3. Imports labels, then milestones, then issues and their comments, then pulls with
   their conversation comments, reviews and review comments.
4. Imports releases, their assets and their bytes, last: an asset can be large, and a
   source that serves the review state but not its releases should not leave the
   issues half-imported.
5. Preserves source numbers, timestamps, open/closed/merged state, labels, mapped
   assignees, milestones and release fields.
6. Carries the access that goes with the repository — teams, collaborators and
   webhooks — last, so a source that refuses its organisation endpoints cannot leave
   the review state half-imported.

## Releases and assets

A release arrives with its tag, target commitish, name, body, draft and prerelease
flags and creation and publication times. Its assets are downloaded with the source
token from the `browser_download_url` the source names (Forgejo's
`/releases/{id}/assets` shape is asked for when the release payload does not carry the
list) and stored where the release API serves from: the bucket when the deployment has
one, otherwise the data volume. The asset record keeps the measured byte size, content
type and the source's download count.

Each release and each asset has its own ledger key. A rerun therefore compares the
ledger and fetches nothing it already has. If a run is interrupted after an asset's
bytes have landed but before the release was recorded, the next run finds the file at
its derived name and resumes; it does not download the bytes again. A release that was
imported without an asset (the source refused it, or the transfer failed) is completed
on a later run, provided the release itself has not changed at the source.

An asset that is missing or forbidden is reported against that asset and does not stop
the release: the release imports with whatever landed, and the failed asset is retried
on the next run. A source that serves assets only to a browser session will return
401/403 for them; use a token that can download release files.

Assets are stored where the deployment keeps uploads — the bucket when one is configured,
otherwise the data volume — uncompressed. A repository with a large release is that much
data plus the Git objects; check the target's free space before importing one, and remember
that a backup has to carry the assets too. A GitHub asset URL
usually redirects to a signed storage host; the importer follows the redirect, and the
source token is not forwarded to that host (the signature is the credential). A source
that requires the token on the redirected URL will refuse the transfer, which is
reported per asset.

## It is resumable

Every imported record is recorded in the `import_ledger` table by
`(source repository URL, source object type, source id)`. The repository URL is part of
the key because Forgejo ids are per repository. Before writing anything, a run asks the
ledger. Interrupt it, run it again, and it continues where it stopped. Releases and
assets use the same table; an asset row names the release directory and file it
produced.

A record that changed at the source since it was imported is reported as
"changed at the source, not overwritten" and left alone. Import is a copy taken once,
not a subscription.

If a target record already exists without a matching ledger row, it is reported and
left untouched — the importer never replaces something that is already there.

Run the import while the instance is quiet. Every write is compare-and-set, so a
concurrent user is never overwritten, but their request can fail on an issue number the
import is about to take.

## Access and webhooks

`--create-owner` creates the owning group from the source organisation:

- Its roster is the source's member list, mapped through `--users`; an unmapped member is
  reported and skipped, like any other person.
- Its admins are the source's owners where the product names them (GitHub does; Forgejo
  lists members, not owners), plus `--owner-admin <login>`. Without one mapped admin the
  import stops before writing anything else: a group nobody can administer is worse than
  no group.

Teams of that group that can use the repository arrive with their members, maintainers
and a grant for this repository only. A collaborator arrives as a per-user grant with the
role the source gave (`admin`, write, or read) — see
[0077](../contributor/decisions/0077-collaborators-are-per-repository.md). Both are
mapped through `--users`; an unmapped login is reported and skipped, never guessed. An
access list the token cannot read is reported in the notes and does not fail the rest of
the import.

Repository webhooks arrive with their URL, events and active state, filtered to the
events this forge emits; a hook that listens only for something Korrekt never sends is
reported and not imported. **Their secret cannot arrive**: neither product returns one,
so each imported hook is unverified until the receiver's secret is set here. The report
says so for every hook, because a hook whose deliveries fail every signature check looks
like a broken forge otherwise.

None of this is overwritten on a later run. The ledger records what this import created;
a team, grant or hook that already exists is left alone and reported.

## What it does not carry

This is the honest list; none of it is imported today.

- Forks, wikis, packages and package registries, CI history and logs, avatars, stars
  and watches.
- Webhook **secrets** (neither product returns one) and webhook delivery history. The
  hook itself arrives without a secret; see above.
- Organisation settings beyond the name, description and roster: security policy, billing
  and anything else the source stores on the organisation.
- Notifications of any kind for imported records, and reactions (emoji) on issues,
  pulls and comments.
- Issue and pull **subscriptions**, saved replies, and review-thread resolution state.
- Author email addresses — the source usually does not expose them, so mapping is
  explicit through `--users`.
- Git LFS objects. A repository that depends on LFS needs a different migration;
  Korrekt does not implement LFS.
- A different Git object format. The target repository uses Enroute's default (SHA-1
  unless the deployment says otherwise), so a SHA-256 source is refused by the fetch
  instead of being converted.
- A pull whose head lives in another repository is recorded with that source head,
  but Korrekt has no forks, so its diff cannot be shown here. A pull whose head branch
  was deleted at the source has its recorded commit id but no object here; its diff is
  unavailable for the same reason.
- A release asset larger than the source will serve in one transfer, or one whose URL
  requires credentials the source does not accept: the asset fails, the release lands,
  and the failure is listed. The run is safe to repeat.

Imported approvals are real reviews. On an **open** pull, an imported approval can
count toward a merge requirement if its commit still matches the head. If that is
not what you want, close the pull before importing or require a fresh review after.

## Exit codes and failures

- `0` — the run finished. Unmapped logins and skipped records are warnings, not
  failures.
- `1` — the source could not be reached, the token was refused, the map was
  unreadable, or at least one write failed. The failures are listed in the output;
  the run is safe to repeat.
- `2` — the arguments were wrong.

A single source list is refused rather than truncated past 100,000 rows (2,000 pages of
50). A source that stops answering fails the page after 30 seconds; the run is safe to
repeat, and the ledger keeps what already landed.

A failed asset does not stop its release, and a failed release does not stop the
reviews; each failure is listed and the run exits `1`. A failed Git fetch does not stop
the review-state import: the repository exists and the rest lands. Repeat the command
later; the fetch is retried because a completed one is what leaves a ledger row, and the
ledger keeps the already-imported records from being written twice. Once a fetch has completed it is not repeated, so a rerun cannot
rewind branches pushed here in the meantime. Keeping refs current afterwards is what a
mirror is for.

## After the import

- The repository gets Korrekt's default trunk protection, like any new repository. The
  source's own protection rules and merge settings are not copied; review them here.
- Invite the mapped people, or let them sign in. Imported records name their Korrekt
  logins even if the account does not exist yet.
- The ledger says which source object became which target, so an operator can answer
  "where did this come from?" without reading logs. Each imported record also appears
  in the audit log as `import.record`, and the repository as `import.repository`.

See [0068](../contributor/decisions/0068-import-is-one-way-and-resumable.md) for the
trade-offs, including why the author map is explicit and why import is not a mirror.
