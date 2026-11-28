# 0112 — The console spans the repositories you can read

- **Status:** Accepted
- **Date:** 2026-11-28
- **Related:** [0062](./0062-console-view.md) (the console),
  [0073](./0073-visibility-is-a-four-rung-ladder.md) (who can read what),
  [0085](./0085-a-board-is-a-strip-of-columns.md) and
  [0088](./0088-an-organisation-may-own-a-board.md) (a board belongs to a repository or an
  organisation), [0097](./0097-a-view-is-a-projection-of-the-list.md) (a view is a projection)

## Context

`/issues` is a personal dashboard: three tabs — assigned, created, mentioned — over the
issues of every repository the reader can see. It is not the console, so working across
repositories means opening a repository, reading its console, going back, opening the next.
The owner's reason for wanting a global view is the same one that produced the home radar:
one board over many repositories, and a filter, is what a person triaging actually uses.

## Decision

**`/issues` is the console (0062), over every repository the reader can read (0073).**

- The same three panes, the same views, and **one write path**: the record pane is live —
  comment, close, relabel, assign, change priority and dates — because a global view that
  cannot be acted on sends the reader back to the repository, which is the problem.
- The pane is not a second implementation. It renders the **selected issue's own repository
  routes**, with the page it was opened from carried as `return_to`, validated as a
  same-origin path so a write cannot be pointed at somewhere else. A write that lands on the
  wrong page is a small thing that makes a console feel broken.
- A row names its repository (`owner/name#12`), and the selection is that name:
  `?selected=owner/name#12`. A same-repository view keeps the short form it already uses.
- **The list is a projection, not a collection.** It is read from the repositories the reader
  can see, bounded by a cap, and narrowed by the filter strip — repository (by name or
  topic), label, assignee, milestone, state and the text query in the dialect search already
  uses. Nothing is indexed for it, because a global index of "everything you can see" is a
  second answer to a question access already answers per repository.
- **The board view stays in the repository console.** A board is a strip of columns owned by
  a repository or an organisation (0085, 0088); a list that spans repositories has no columns
  to be in. The cross-repository switcher offers Backlog, Issues and Gantt (0097).
- The personal tabs are gone as tabs. What they selected is a filter the strip can express
  (`assignee:@me`, `author:@me`), so there is one way to narrow the list rather than a tab
  bar and a query language that disagree.

## Consequences

- Reading across repositories costs one pass over the repositories the reader can see, in the
  same shape the dashboard already reads them. That is the price of not keeping a global
  index, and it is why the page caps what it draws.
- A capability added to the repository console is available globally for free, and a
  capability that only works when the repository is fixed — the board — is visibly absent.
- `return_to` is a parameter every console action has to honour. A new action that forgets it
  still works, and drops the reader into the repository console; the tests that matter are
  the ones asserting a write returns where it came from.
