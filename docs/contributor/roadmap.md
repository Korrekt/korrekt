# Roadmap

Two questions this page answers: _is Korrekt a replacement for what I run now?_ and
_can I use it today?_

## Status

The application is implemented and tested (roughly 410 tests, `bun check` clean),
against the JSONL store of an earlier design. The move to rqlite
([0007](./decisions/0007-persistence-rqlite.md)) and the changes that follow from
the current decision set are the work in flight.

| Area                                      | State                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Git over HTTPS, authorize hook            | implemented                                                                                                  |
| REST `/api/v3`                            | implemented: repos, issues, pulls, labels, teams, notifications, search, releases, protection, admin, mirror |
| GraphQL subset                            | implemented, grown from captured `gh` traffic                                                                |
| Issues, pull requests, reviews            | implemented                                                                                                  |
| Check runs, statuses, merge gate          | implemented                                                                                                  |
| Native pipeline, runner, job capabilities | implemented                                                                                                  |
| Approvals beyond GitHub's flat model      | designed; implementation follows the rules model                                                             |
| rqlite store, migrations, snapshots       | **in progress**                                                                                              |
| Proposal branches (no forks)              | designed; implementation pending                                                                             |
| Documentation site at `/docs`             | **in progress**                                                                                              |
| Pages UI for every API surface            | partial: the visual system is real, most screens are not                                                     |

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
| SSO (OIDC), passkeys, email codes                               | yes                                         |
| Custom roles                                                    | no, fixed GitHub roles                      |
| Wiki, registry, pages, discussions, gists, sponsors, codespaces | no, by decision                             |
| Mirroring                                                       | pull and push                               |

## Divergences, stated plainly

- **No SSH transport.** `git@` does not exist here.
- **No Git LFS.** A repository that needs it needs different software.
- **No forks.** Contributions arrive as proposal branches inside one repository.
- **Squash only.** Merge commits and rebase merges cannot be produced on this
  substrate, and pretending otherwise would lose review fidelity.
- **No custom roles.** Clients project fixed roles; a custom role would have to be
  rounded down, and rounding has a wrong direction.
- **Four visibility levels.** `organisation` is reported as `private` over the API
  because GitHub has no fourth level.

## Not planned

Nothing on this page is a promise with a date. Decisions are recorded in
`docs/contributor/decisions/`; a change of direction is a new decision, not a silent addition.
