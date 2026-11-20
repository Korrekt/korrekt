# 0005 — `gh` CLI compatibility

- **Status:** living document. Update it when a route lands or `gh` changes what it sends.
- **Reference client:** `gh` 2.45.0 (the version in this environment).

## How this was assessed

Four passes, in this order:

1. **Route inventory.** Every REST route in `src/api/v3` and every GraphQL root field in
   `src/api/graphql/schema.ts`, compared against what the reference `gh` sends for each
   command.
2. **Existing coverage tests.** `tests/api.test.ts` and `tests/graphql-gh.test.ts` exercise
   the paths `gh` uses for `repo`, `issue` and `pr`, including the `issueOrPullRequest`
   lookup and the `gh pr status` search.

3. **Live replay.** The reference `gh` run against the compose stack with a real token,
   which is what turned three rows from "probably" into "no, and here is why": `gh issue
   lock` and `gh issue delete` speak **GraphQL**, not the REST routes that existed for them,
   and `gh repo edit --add-topic` **reads** the topic list before writing it. Marked ✔︎.

4. **Captured queries.** `GH_DEBUG=api` on the reference client, for the shapes that had to
   be grown rather than guessed: `gh repo view --json
   latestRelease,languages,licenseInfo,primaryLanguage` sends one query carrying all four,
   and `tests/graphql-gh.test.ts` pins that shape.

Legend: ✅ works · 🟡 partial · ⬜ missing · ⚠️ out of scope by decision.

## Verdict

The core loop — authenticate with the CLI's own sign-in, clone, browse, file an issue, open
a pull request, review it, merge it, delete a label, publish a release — works, and a fork
carries the parent's branches and tags, so `gh repo fork --clone` is a working copy (D46).
What is missing is adjacent: things that need a feature the substrate does not have
(Actions) or small endpoints nobody has needed yet (issue delete, lock, transfer).

One real bug was found while writing this: GraphQL `search(type: ISSUE)` returned only
pull requests, so `gh issue list` could never list an issue. Fixed in `schema.ts`; search
now returns both kinds and honours `is:issue`, `is:pr`, `assignee:`, `label:` and
`milestone:`.

## Authentication

| Command | Status | Notes |
|---|---|---|
| `gh auth login --with-token` | ✅ | Reads a token from stdin and validates it against `GET /user`. |
| `gh auth login --hostname <host>` | ✅ | The OAuth device flow (D34): `POST /login/device/code`, the verification page at `/login/device`, and `POST /login/oauth/access_token`. Works against Korrekt exactly as it does against a GHES instance. |
| `gh auth status` ✔︎ | ✅ | `GET /`, `GET /user`, GraphQL `viewer`. |
| `gh auth token`, `setup-git` | ✅ | Client-side; `setup-git` writes the credential helper that Git then uses. |

## Repositories

| Command | Status | Notes |
|---|---|---|
| `gh repo list` | ✅ | GraphQL `repositoryOwner.repositories` for users and groups; `--visibility`, `--source`, `--fork` map to its arguments. |
| `gh repo view` ✔︎ | 🟡 | GraphQL `repository` covers the default view and every `--json` field this file used to list as missing: `homepageUrl`, `latestRelease`, `licenseInfo`, `languages` and `primaryLanguage` all resolve (both heuristics are described under "GraphQL gaps"). Still absent: `milestones`, `mentionableUsers`, `watchers`, `isMirror`, `isTemplate`, `securityPolicyUrl`, `collaborators` and `branchProtectionRules`. |
| `gh repo create` | ✅ | `POST /user/repos`, `POST /orgs/:org/repos`; `--source` pushes, which Git does. |
| `gh repo clone` ✔︎ | ✅ | Git over HTTPS, anonymous for public repositories (D31). |
| `gh repo delete` | ✅ | `DELETE /repos/:owner/:repo`. |
| `gh repo edit` ✔︎ | ✅ | `PATCH /repos/:owner/:repo` for description, visibility, archive and homepage; `GET`…/topics` then `PUT …/topics` for `--add-topic`/`--remove-topic` (the GET is not optional — its absence is a 404 that reads like "no topics here"). |
| `gh repo archive` / `unarchive` | ✅ | Archive flag on the same PATCH. |
| `gh repo fork` | ✅ | `POST /repos/:o/:r/forks` records the parent and copies the parent's branches and tags into the fork **before it answers** (D46): the fork asks Enroute to fetch `http://enroute:8080/<parent>.git` with a credential Korrekt mints for that one call, so `gh repo fork --clone` gets a working copy. A copy that fails answers 502 naming the empty repository, and repeating the request finishes it while the fork has no refs. Refs only: issues, labels, milestones and review state stay with the parent. Needs Enroute's `git.allow_private_remotes` for the internal http fetch — `enroute dev` sets it; a `serve` deployment must (docs/0003-operations.md). |
| `gh repo rename` | ⚠️ | Enroute keys a repository by its path; moving a key breaks every clone URL (documented in settings). |
| `gh repo sync` | ⚠️ | Mirroring is unexposed; Enroute can do it. |
| `gh repo deploy-key` | ⚠️ | No SSH (D20). |
| `gh repo set-default` | ✅ | Client-side. |

## Issues

| Command | Status | Notes |
|---|---|---|
| `gh issue list` ✔︎ | ✅ | GraphQL search with `is:issue`; also `GET /repos/:o/:r/issues` with `state`, `labels`, `milestone`, `assignee`, `creator`, `sort`. |
| `gh issue view` ✔︎ | ✅ | GraphQL `issueOrPullRequest` with comments, or REST `/issues/:number`. |
| `gh issue create` ✔︎ | ✅ | `POST /issues` with labels, assignees, milestone. |
| `gh issue close` / `reopen` ✔︎ | ✅ | `PATCH /issues/:number`, and the GraphQL mutations. |
| `gh issue comment` ✔︎ | ✅ | `POST /issues/:number/comments`. |
| `gh issue edit` ✔︎ | ✅ | `PATCH /issues/:number` for title, body, labels, assignees, milestone and state. |
| `gh issue delete` ✔︎ | ✅ | GraphQL `deleteIssue`, plus `DELETE /issues/:number`. The GraphQL path is the one the CLI takes; the REST route exists for scripts. |
| `gh issue develop` | 🟡 | `POST /repos/:o/:r/git/refs` exists and validates names with the parts of `git check-ref-format` that matter; the reference `gh` answers "not currently available" for this host, so the command itself could not be replayed. |
| `gh issue lock` / `unlock` ✔︎ | ✅ | GraphQL `lockLockable`/`unlockLockable` over a `Lockable` **interface** (gh selects `locked` on it directly, so a union fails), plus `PUT`/`DELETE /issues/:number/lock`. A pull request locked through the same route is a pull request, as on GitHub. |
| `gh issue pin` / `unpin` | ⬜ | GraphQL-only on GitHub; no mutation here. |
| `gh issue transfer` | ⬜ | No move between repositories (Enroute has no cross-repo move). |
| `gh issue status` | ✅ | `assignee:@me` and `mentions:@me` both answered, from the record and the thread; the viewer is never counted as mentioning themselves. |

## Pull requests

| Command | Status | Notes |
|---|---|---|
| `gh pr list` ✔︎ | ✅ | GraphQL search with `is:pr`; REST `/pulls` with `state`. |
| `gh pr view` ✔︎ | ✅ | GraphQL pull request, REST `/pulls/:number`. |
| `gh pr create` ✔︎ | ✅ | `POST /pulls` from an existing head branch, including a cross-repository head (`--head owner:branch`, `--head owner/repo:branch`) resolved against that repository's refs. `gh pr diff` and `gh pr checks` refuse a cross-repository head honestly rather than reading the wrong repository. |
| `gh pr checkout` | 🟡 | Works for branches in the same repository, and for a fork's branch now that a fork carries the parent's history (D46). |
| `gh pr diff` ✔︎ | ✅ | `GET /pulls/:number` with `.diff` / `.patch`. |
| `gh pr review` ✔︎ | ✅ | `POST /pulls/:number/reviews`; approve, request changes, comment. |
| `gh pr merge` ✔︎ | ✅ | `PUT /pulls/:number/merge`, **squash only** (D21); honours protection and team rules (D33). |
| `gh pr close` / `reopen` | ✅ | `PATCH /pulls/:number`. |
| `gh pr ready` / draft | ✅ | `PATCH /pulls/:number` with `draft`, plus the GraphQL mutations. |
| `gh pr checks` ✔︎ | ✅ | One line per job of the pull request's runs, because each finished job writes a check run (D38). Verified: `build pass`, `test pass`. |
| `gh pr status` ✔︎ | ✅ | Assigned, created and `review-requested:@me` — review requests are read from the pull's record, not guessed. |
| `gh pr comment` | ✅ | `POST /issues/:number/comments` (pull requests share the comment route, as on GitHub). |
| `gh pr edit` | ✅ | `PATCH /pulls/:number`; reviewers through `requested_reviewers`, labels and assignees through the record's own fields. gh reaches it over GraphQL (`updatePullRequest`, `addLabelsToLabelable`, `Repository.labels`, `assignableUsers`), all of which accept a pull. |
| `gh pr lock` / `unlock` | ✅ | The same `Lockable` mutations, with the pull request resolved by number. |

## Releases and labels

| Command | Status | Notes |
|---|---|---|
| `gh release list` / `view` | ✅ | `/releases`, `/releases/tags/:tag`. |
| `gh release create` | ✅ | With `--notes`, `--notes-file`, `--target`, assets. |
| `gh release edit` / `delete` | ✅ | `PATCH` / `DELETE /releases/:id`. |
| `gh release upload` | ✅ | `POST /releases/:id/assets?name=…` with the bytes as the body. |
| `gh release download` / `delete-asset` | ✅ | `GET` / `DELETE /releases/assets/:id`. |
| `gh label list` / `create` / `edit` / `delete` | ✅ | `/labels`, `/labels/:name`. |
| `gh label clone` | 🟡 | A client-side loop over list + create; works, one request per label. |

## Search, orgs, status, api

| Command | Status | Notes |
|---|---|---|
| `gh search repos` / `issues` / `prs` | ✅ | `/search/repositories`, `/search/issues` through one parser (`src/lib/search-query.ts`) that REST and the web UI share: `repo:`, `org:`, `state:`, `is:`, `author:`, `assignee:`, `mentions:`, `review-requested:`, `reviewed-by:`, `label:`, `milestone:`, `topic:`, `archived:`, `in:`, `type:`, `sort:`, quoted phrases and `-`/`no:` negation. A pull's labels and assignees are searched since they are stored on the record. |
| `gh search users` | ✅ | `/search/users`. |
| `gh search code` | ✅ | `/search/code` — a bounded scan across readable repositories (D27), not an index. |
| `gh search commits` ✔︎ | ✅ | `GET /search/commits`, a bounded scan of each readable repository's default branch (D27) with `incomplete_results` when the cap is hit. |
| `gh org list` | ✅ | `GET /user/orgs` — stored groups plus the namespaces your claims name. |
| `gh issue status` | ✅ | `filterBy: {assignee, createdBy, mentioned, states}` over GraphQL, which is the shape the command sends; the REST half answers the same because both use one parser. |
| `gh release list` | ✅ | `Repository.releases` ordered by `createdAt` or name, with `isLatest` set on the newest published release. |
| `gh label list` | ✅ | `Repository.labels(query:)` — an empty query means every label, anything else matches the name or description case-insensitively. |
| `gh org list` | ✅ | `Query.user(login:)` and `User.organizations`, from stored group membership and the namespaces your claims name. |
| `gh status` | ✅ | Composed from the GraphQL searches; the REST half agrees because both use one parser. The activity feed it loads first (`/users/:login/received_events`) answers an empty page: Korrekt keeps no timeline. |
| `gh api <path>` | ✅ | Any implemented route; anything below 404s. |
| `gh run list` | ✅ | `GET /repos/:o/:r/actions/runs`, with workflow ids resolved through `/actions/workflows`. |
| `gh run view` | ✅ | The run, its jobs and their steps; numeric ids are the run number and `<run><nn>` for a job, because `gh` decodes them as integers. |
| `gh run view --log` / `--log-failed` | ✅ | The logs endpoint answers with a zip of `<job>/<step>_<name>.txt`, which is the shape `gh` matches. Note `gh` caches the zip under `$TMPDIR/gh-cli-cache`; a stale cache is a stale log. |
| `gh run download` | ✅ | List + `archive_download_url` + `/actions/artifacts/:id/zip`; extracts into `./<artifact>/`. |
| `gh run rerun` | ✅ | Queues a new run of the same commit and pipeline; the old run is left as it was. |
| `gh workflow list` | ✅ | One pipeline file, so one workflow, id `1`. |
| `gh workflow run` | ✅ | `POST /repos/:o/:r/actions/workflows/:id/dispatches`; the ref is resolved to a commit and the pipeline is read from it. |

## Out of scope, and why

| Command | Why |
|---|---|
| `gh gist` | No gist model, and not a forge feature. |
| `gh project` | Projects are not modelled. |
| `gh cache`, `secret`, `variable` | No cache and no repository secrets: a pipeline reads `env` from `.korrekt/ci.yml` (D39). |
| `gh ruleset` | Branch protection lives in protection rules, not rulesets. |
| `gh ssh-key`, `gpg-key` | No SSH (D20); commit signing is not modelled. |
| `gh codespace` | GitHub-hosted feature. |
| `gh alias`, `config`, `extension`, `completion` | Client-side; they work and never touch the API. |

## Groups and membership

There are two membership sources, chosen per group (D36). A group is a namespace whose
membership normally comes from the identity provider's claims (`korrekt:<group>:read` /
`:write`, or `korrekt:admin`); a group whose record says `membershipSource: korrekt` keeps
a roster in Korrekt instead, and the claims for it are ignored. `GET /orgs/:org` merges the
stored record (display name, description) over the namespace. Teams have their own stored
member and maintainer lists because review routing needs a named set of people
(`TeamRecord`), and they never grant access by themselves (D32).

Consequences for `gh`:

- `gh org list` works; the list is "groups your claims name, groups your teams belong to,
  and every group that owns a public repository".
- `/orgs/:org/members` and `/orgs/:org/members/:login` read whichever source the group
  uses. The write side, `PUT`/`DELETE /orgs/:org/memberships/:login`, answers 409 with the
  reason on an IdP-managed group rather than pretending to change access. There is no
  `/orgs/:org/public_members` and no `/user/memberships/orgs/:org`, so a script that expects
  those answers 404.
- `/orgs/:org/teams` and `/orgs/:org/teams/:slug/memberships/:login` do exist, so a script
  can manage team rosters.

## Missing endpoints, ranked by what they unlock

Closed since the first pass: issue delete, ref creation, issue and pull lock (both
dialects), commit search, topics and homepage, and the org member routes (which arrived
with D36's roster — writes only on a Korrekt-managed group). What remains:

1. **Nothing.** Every entry the first pass listed has since been implemented; what remains
   is recorded in the sections above rather than as a ranked gap list.
2. `collaborators` and `branchProtectionRules` in GraphQL, for `gh pr list --json` and
   `gh repo view --json`. The release, licence and language fields left this list: see
   "GraphQL gaps" for what they answer and what remains heuristic.
3. `gh issue transfer` — no cross-repository move in the substrate.
4. A user activity feed (`/users/:login/events`), which `gh status` loads before it
   composes its sections. Korrekt keeps no timeline, so the endpoint answers an empty page.

## GraphQL gaps that show up in `--json` output

`gh repo view --json latestRelease,languages,licenseInfo,primaryLanguage` now answers in
full. The query `gh` 2.45.0 sends for it was captured with `GH_DEBUG=api`, and
`tests/graphql-gh.test.ts` exercises that shape.

`latestRelease` is the newest release in the projection by `createdAt`, with drafts left out
because a draft has not been published; `null` means the repository has no releases.

The other two are read from the default branch's file tree, and both are heuristics with a
stated limit:

- **Languages.** `languages` and `primaryLanguage` classify the default branch's files by
  extension. `LanguageEdge.size` counts **files, not bytes** — a byte count would cost a
  read of every blob — so the percentages `gh repo view` derives from it are shares of the
  language-bearing files, not of the repository's size. The walk is bounded twice: Enroute's
  `ListTree` truncates at its own limit and the resolver caps the listing at 20 000 blobs.
  A truncated or unreadable tree answers an empty list and a `null` `primaryLanguage`
  rather than a percentage list computed over part of a repository, and a repository whose
  files have no known extension reports nothing at all.
- **Licence.** `licenseInfo` reads a **root-level** `LICENSE`, `LICENCE`, `COPYING` or
  `UNLICENSE` (with or without an extension) and names the licence only when the opening
  text carries the phrases that identify it: MIT, Apache-2.0, BSD-3-Clause, GPL-3.0, ISC.
  Everything else — BSD-2-Clause, LGPL, AGPL, a `LICENSE` that is a paragraph of prose —
  answers `null`. So does a repository with no licence file, and so does one whose licence
  lives in a subdirectory, since that licence governs the directory rather than the
  repository. Naming a licence by its file name alone would put a guess in front of the
  reader as fact. The REST `license` field is still `null` everywhere: detection means a tree
  walk and a blob read per repository, which is a fair price once and a poor one for a
  hundred entries in a list. `gh` asks over GraphQL, so the field it reads answers.

What still does not resolve: `teams`, `statusCheckRollup` content, the project and
discussion types, and the `gh repo view --json` fields `milestones`, `mentionableUsers`,
`watchers`, `isMirror`, `isTemplate`, `securityPolicyUrl`, `collaborators` and
`branchProtectionRules`. `gh <cmd> --json <field>` asking for one of those fails with a
schema error rather than returning null, which is the correct failure mode: the field
genuinely does not exist here.
