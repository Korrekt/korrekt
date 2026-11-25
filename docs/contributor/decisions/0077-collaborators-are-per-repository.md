# 0077 — A collaborator is one person's grant on one repository

- **Status:** Accepted
- **Date:** 2026-11-25

## Context

Access comes from groups (claims or a stored roster) and from team grants
([D36](0021-organisations.md)). There was no way to give one person
read or write on one repository without inventing a team for them. Forgejo and GitHub
both have per-user collaborators, and an import that drops them hands the migrator a
repository their colleagues can no longer open — the first thing that reads as "this
migration lost my permissions".

The web interface has a card for it — **Settings → Access** — because a role that can be
granted only through `gh api` is one most people cannot grant. The REST routes are the
same surface the import writes through.

## Decision

A **collaborator record** is `{repo, login, permission}` with a `repo:login` id, stored
globally because a grant has no repository bucket of its own and a lookup must not open
every repository. It is additive with group- and team-derived access: it can widen what
someone reaches and can never take access away, exactly like a team grant.

The settings are GitHub's, mapped onto the three roles this forge has:

| GitHub sends       | Stored  |
| ------------------ | ------- |
| `admin`            | `admin` |
| `maintain`, `push` | `write` |
| `triage`, `pull`   | `read`  |

REST is GitHub's shape: `GET`/`PUT`/`DELETE /repos/{owner}/{repo}/collaborators`,
`GET …/collaborators/{username}`, and `GET …/collaborators/{username}/permission`.
Granting and revoking require administering the repository (its group's admin role, an
`admin` team grant, or an instance administrator) — write is not enough to hand out
write, or every writer could make every login a writer.

## Consequences

- Access resolution reads one more list per request, as it already does for team grants.
  A deployment with many thousands of collaborators would want an index keyed by login;
  this one has the same shape and cost as the team path it sits beside.
- A grant is audited (`collaborator.update`, `collaborator.delete`) in the same write as
  the record, like every other access mutation.
- The import maps source collaborators through the author map, so an unmapped login is
  reported and skipped rather than guessed. Teams and their repository grants arrive the
  same way, and a repository hook arrives without its secret — neither product returns
  one — and the report says so.
- Deleting a grant does not remove access the person has through a group or a team; the
  sets are unions, and the narrower record was never the only source.
