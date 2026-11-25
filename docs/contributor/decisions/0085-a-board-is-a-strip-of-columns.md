# 0085 — A board is a named strip of columns in one repository

- **Status:** Accepted; scope superseded by [0088](./0088-an-organisation-may-own-a-board.md)
- **Date:** 2026-12-01

## Context

Forgejo gives every repository kanban boards, and `has_projects` answered `false` here —
honestly, but the capability was missing. The roadmap asked the question first: are there
many boards, or one per repository, and where does a card point?

GitHub's answer is the _Project_ (formerly ProjectV2), which is owned by a user or an
organisation, spans repositories, and carries free-form items that are not issues at all.
That is a different product with a different access model: a cross-repository board reads
work the board's reader may not be allowed to see, and a free-form card has no subject to
link to.

## Decision

A project is a **record on a repository**, holding its columns as an ordered list:

```ts
{name, body, state: "open" | "closed", columns: Array<{id, name}>, createdBy, …}
```

A card is one row per board and subject, with the id naming both:

```ts
{id: `${projectId}:${kind}:${number}`, projectId, columnId, subjectKind: "issue" | "pull",
 subjectNumber, position, …}
```

- **Many named boards per repository**, not one. A triage board and a release board draw
  the same issues differently, and one board cannot be both.
- **Columns live inside the project record.** Reordering or renaming a column is one write
  of one record, not a second collection whose order has to be repaired. The column id
  names its project, so a column cannot be moved to another board.
- **A new board opens with Todo, In progress, Done**, in that order. An empty board with no
  columns is a page with nothing to press.
- **A card names an issue or a pull request in this repository.** Adding the same subject
  twice returns the card that exists; the id makes that structural rather than a check.
- **Moving a card is one write**: a column change, a position, or both, audited as
  `project.card` in the same transaction (rule 13).
- **Deleting a column deletes its cards; deleting a board deletes its cards**, cards first,
  so a failed pass is recoverable by retrying. A subject being closed or deleted does not
  remove its card: a closed issue is a card in _Done_, which is what the board is for.
- **REST is GitHub's path shape** — `/repos/{owner}/{repo}/projects`,
  `…/projects/{id}/columns`, `…/projects/columns/{id}/cards` — so a client that knows the
  shape finds it, and `/projects/{id}/board` answers the whole strip in one read for the
  page. GraphQL answers `projectCards` on an issue and a pull from the same rows.
- **`has_projects` answers `true`** on REST again.
- **Repository scope only.** Organisation boards, free-form cards, drafts, custom fields
  and views are not implemented; a board's reader is the repository's reader.

## Consequences

- No migration: projects and cards are new kinds in the store's generic records table.
- The web page is two routes over the same API — a list that creates, and a board that
  draws columns and moves a card with a plain form post, so the board works without
  JavaScript.
- An issue sitting on two boards appears on both; that is the point of named boards and
  the reason the card id carries the project.
- Organisation-level projects would need an owner other than the repository and a
  cross-repository read policy. If they are ever wanted, it is a new record that supersedes
  this one rather than a widening of it.
