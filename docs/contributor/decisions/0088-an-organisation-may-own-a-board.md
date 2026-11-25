# 0088 — A board's owner may be an organisation

- **Status:** Accepted
- **Date:** 2026-12-04
- **Supersedes:** [0085](./0085-a-board-is-a-strip-of-columns.md), in its scope clause only

## Context

0085 gave boards to repositories and said so plainly: "repository scope only … organisation
boards would need an owner other than the repository and a cross-repository read policy. If
they are ever wanted, it is a new record that supersedes this one rather than a widening of
it." Forgejo has organisation boards, the owner asked for them, and this is that record.

Two things 0085 got right and are kept: a board is a named strip of ordered columns held in
the board's own record, and a card is one row per board and subject. Two things have to
change: the owner, and what a card's subject is allowed to be.

## Decision

**A board's owner is one repository or one organisation. A card on an organisation board
names its repository.**

- The record is the same shape, with `group` set for an organisation board. Repository
  boards stay in the repository's collection; organisation boards live in
  `groupProjects` / `groupProjectCards`, which are instance-wide collections carrying the
  owning group. Two collections rather than one because a repository board is scoped by the
  store's own key and an organisation board is not — one collection would have to invent a
  composite scope for the second case.
- `ProjectCardRecord` gains an optional `repository`. On a repository board it is absent and
  the board answers the question; on an organisation board it is required, because `#12` is
  ambiguous the moment a board spans repositories.
- **Adding a card to an organisation board takes `{repository, number}`, and the repository
  must belong to the organisation.** That is the cross-repository policy 0085 was worried
  about, answered by a rule rather than by a general mechanism: a board cannot reach outside
  its own owner.
- **Reading a board is membership; reading a card is the repository's own visibility.** They
  are different questions. A member sees the board, and a card whose repository they cannot
  read is left out of the projection — otherwise one public repository in the organisation
  would publish every private card on the board. Writing a board is `isGroupAdmin`.
- The routes are the repository ones with the owner changed: `/orgs/{org}/projects`,
  `…/projects/{id}/columns`, `…/projects/columns/{id}/cards`, `…/projects/{id}/board`.
- The pages are the repository pages with one added word per card: an organisation board's
  cards print their repository, and the add form asks for it.
- Everything else is 0085 unchanged: the three default columns, one write to move a card,
  cards deleted with their column and their board, audited as `project.*` in the same write
  as the mutation.

## Consequences

- `has_projects` remains `true`, and is now true of organisations as well as repositories.
- A card on an organisation board remembers its repository forever; there is no "this
  repository was renamed" repair, because a repository key is the identity used everywhere
  else in this store.
- An organisation board over a repository that is later deleted keeps the card, which then
  draws as its number with no title — the same way a dependency row survives its issue
  (0082).
- Personal boards (GitHub's user-owned ProjectV2) remain unimplemented: a person's board
  would be a third owner with the same rules as an organisation's and no stated need.
