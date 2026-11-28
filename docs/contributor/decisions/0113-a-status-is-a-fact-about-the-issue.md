# 0113 — A status is a fact about the issue, not a column in a board

- **Status:** Accepted; the ladder is superseded by [0114](./0114-a-column-is-a-decision.md)
- **Supersedes:** the column model of [0085](./0085-a-board-is-a-strip-of-columns.md) and
  [0088](./0088-an-organisation-may-own-a-board.md)
- **Date:** 2026-11-28
- **Related:** [0094](./0094-priority-and-dates-are-fields.md) (a fixed ladder on the record),
  [0097](./0097-a-view-is-a-projection-of-the-list.md),
  [0112](./0112-the-console-spans-repositories.md)

## Context

0085 put a board's columns inside the board's own record, which is right for a board that
belongs to one repository and wrong for the thing the owner wants most: one board over
everything. If the stage an issue is in lives in a column of one board, then the issue has
no stage outside that board, a second board has to say it again, and a list spanning
repositories has nothing to group by.

The alternative — a free-form card item, as GitHub Projects does — was refused in 0085 for
good reasons and stays refused: a card is an issue here, not a new kind of record.

## Decision

**The stage of work is a field on the issue**, in the same shape as priority (0094): a fixed
ladder of words, ordered, with absent meaning "not triaged yet".

```
not_now → maybe → investigating → in_progress → on_hold → qa
```

- **Done is not on the ladder.** An issue is done when it is closed. One answer to "is this
  finished", not two that can disagree; the board draws closed issues in its last column and
  the status a closed issue carries is history, not a promise.
- **A board is a saved filter over that strip.** Its record keeps a name, a body, its scope
  and its filter; its columns come from the ladder and are no longer stored. A repository
  board and the global board are the same strip over different sets, so a board can be
  created anywhere without deciding what stages exist.
- **A card is an ordering, not a column.** A card row keeps `{boardId, subject, position}`;
  which column it appears in is the issue's status. Dragging a card to another column writes
  the issue's status; dragging within a column writes the position. Two writes for a
  cross-column drag, and a failure between them leaves the card in the right column at the
  wrong place, which is the harmless half.
- **Everything that already had a stage keeps working**: `state` still closes, and a closed
  issue still appears in the board's last column, which 0085 already said.
- **The ladder is not configurable.** A deployment with custom stages is JIRA's data model,
  which the roadmap refuses. A stage this list lacks is a label.

## Consequences

- Existing boards lose their columns. `0015` maps each stored column by name onto the ladder
  (`todo` → no status, `in progress` → `in_progress`, `done` → closed) and leaves the card
  rows with a position and no column; a column whose name matches nothing leaves its cards
  untriaged, which is visible and fixed by moving them once.
- Status changes are audited (`issue.status`) and are the natural trigger for a webhook and
  for the "bubbles up when ignored" behaviour the owner asked for; both are later decisions,
  not part of this one.
- The API grows a field GitHub does not have. It is recorded as a divergence rather than
  dressed up as a GitHub field: `status` on the issue JSON and in GraphQL, `PATCH`-able on
  the issue, and validated against the ladder.
