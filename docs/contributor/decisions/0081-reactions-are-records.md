# 0081 — A reaction is a record, one per person per content

- **Status:** Accepted
- **Date:** 2026-11-25

## Context

`reactionGroups` was hardcoded to `[]` over GraphQL and REST payloads had no `reactions`,
so a pull request could not be given a thumbs-up — the smallest collaborative act a forge
has, and one Forgejo and GitHub both offer.

The store's generic `records` table takes a new kind without a migration, so the cost is a
record type and its routes rather than a schema change.

## Decision

1. **One row per person, subject and content.** The id is
   `<kind>:<subject>:<login>:<content>`, so a second click is the same row and one person
   may hold a thumbs-up and a heart on one issue, as on GitHub. Eight contents, GitHub's
   names and spellings (`+1`, `-1`, `laugh`, `hooray`, `confused`, `heart`, `rocket`,
   `eyes`).
2. **A subject is an issue, a pull or a comment.** Issues and pulls share the number
   sequence, so the record stores the kind; a comment stores its own id, because comments
   have no number.
3. **REST is GitHub's shape**: list, add and remove by reaction id, on
   `/issues/{n}/reactions` and `/issues/comments/{id}/reactions`. Reacting needs read
   access; removing is yours or an instance administrator's.
4. **The summary rides on the subject's own JSON** (`reactions.total_count` and one count
   per content), which is what a client draws without a second read. A list of rows shares
   one pass over the repository's reactions; a single-pull read computes it for that pull.
5. **GraphQL answers `reactionGroups`** with counts and `viewerHasReacted`, which is the
   shape the schema already declared.
6. **The console draws counts and one menu** that adds or removes the reader's own
   reaction; a second click on the same content is the undo. Comment reactions are drawn
   as counts in the thread; adding one from the pane is a later card if anyone asks.

## Consequences

- Every reaction is audited (`reaction.add`, `reaction.remove`) in the same write as the
  record, like every other mutation (0038).
- A reaction is not a notification: reacting does not open a thread or mail anybody.
- The import still ignores reactions, which `docs/admin/import.md` says; adding them to
  the importer is a separate card because the ledger needs a source id per reaction.
