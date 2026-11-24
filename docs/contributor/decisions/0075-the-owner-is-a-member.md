# 0075 — The owning account is a member of its own namespace

- **Status:** Accepted (amends [0073](0073-visibility-is-a-four-rung-ladder.md) for repositories a person owns)
- **Date:** 2026-11-24

## Context

`POST /user/repos` names the caller's login as the owner, so a personal repository's key
is `alice/widgets` — the same shape as a group's. Access was built only from group
claims, stored rosters and team grants, so nothing matched that key: the person who
created the repository was refused write (a 403 on creation) and every read (a 404 on
every route, including the page).

The default visibility made it worse rather than better. [0073](0073-visibility-is-a-four-rung-ladder.md)
defines `organisation` as "members of the owning organisation", and a login is not an
organisation, so a personal repository created with the default could be read by an
instance administrator and by nobody else. Pushing this checkout to a development
instance is what surfaced it: the repository's own creator could not open the page.

## Decision

Two rules, both small and both in the access evaluator:

1. **A login is a namespace its account writes, reads and administers**, unless a group
   record holds that key. The group wins, because a key can only belong to one of them
   and the group's membership is explicit; an account whose login happens to spell a
   group's key is not a member of it.
2. **A repository created under a person starts `private`.** The `organisation` rung
   stays available to a person who asks for it — the owner is a member, so it reads as
   `private` plus whatever grants a team later adds — but it is not the default, because
   a rung that names an organisation should not be the default for a repository that has
   none. Group-owned repositories keep `organisation` as their default.

The create form follows: the visibility chooser starts at Private, and Organisation is a
deliberate choice made beside the owner field.

## Consequences

- A person can create, read, write, administer and delete a repository under their own
  handle with no group at all. `gh repo create` creates a personal repository instead of
  answering 403.
- Nothing widens for anyone else: the login added to the caller's write set is their own,
  so it matches only keys that already begin with it, and a group with the same key
  removes it.
- A personal repository defaulting to `private` means its owner can reach it and nobody
  else can, which is what a person means by "my repository". Widening it is a deliberate
  edit in settings.
- The ladder's four rungs are unchanged; what changed is that the ladder has an answer
  for the one kind of owner it did not have before.
