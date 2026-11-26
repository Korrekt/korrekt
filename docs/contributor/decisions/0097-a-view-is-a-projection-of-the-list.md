# 0097 — A view is a projection of the list

- **Status:** Accepted
- **Date:** 2026-11-26

## Context

Plane, Linear and Kaneo all read the same issues in more than one arrangement: a strip of
columns, a backlog, a list and a timeline. Korrekt already has two of them — the board is
a strip of columns over issues and pulls
([0085](./0085-a-board-is-a-strip-of-columns.md),
[0088](./0088-an-organisation-may-own-a-board.md)) and the issues console is the list
([0062](./0062-console-view.md)) — but they are separate pages, and the backlog and the
timeline are owed.

Three implementations are available, and two of them are traps:

- a **saved view** record (name, filter set, owner, a shared-with list);
- a **view table** that copies the rows it needs into a shape convenient for drawing;
- a **projection**: the list's own rows, arranged differently, addressed by the URL.

A saved view is a second access-controlled object with its own permissions, its own
rename/duplicate/delete surface, and a stale copy of filters that the console's own filters
must then disagree with. A view table is a cache with a write path, and the first bug is a
bar that outlives the issue's due date. Neither is needed: the arrangements differ in
**where the same records are read**, not in what they read.

## Decision

The console draws **four views of the same issues, in this order: Board, Backlog, Issues,
Gantt.**

- **One switcher, one console.** The four are segments of one switcher in the console bar.
  They share the filter rail and the record pane: whichever view selected an issue, the
  pane answers it with the same facts, thread and reply. A view does not grow its own pane
  or its own filters.
- **No new record kind, no store table, no saved view object.** Opening a view writes
  nothing. There is no view row to permission, rename, duplicate or clean up when a
  repository is deleted.
- **A view is a URL.** `?view=board`, `?view=backlog`, `?view=issues`, `?view=gantt`,
  beside the console's existing parameters (`state`, `labels`, `assignee`, `milestone`,
  `sort`). `issues` is the default and may omit the parameter, as the console does today.
  A view is therefore shareable and bookmarkable, and it composes with labels, assignees
  and milestones because it is the same query, not a second one.
- **The fields are the only addition.** `start_on` and `due_on` are nullable dates on the
  issue record, and `priority` is one of `urgent`, `high`, `medium`, `low` or absent — a
  closed vocabulary, not a custom field. A migration adds them; the record kind, the
  number sequence and every other list are unchanged, on
  [0093](./0093-a-subtask-is-a-normal-issue.md)'s reasoning that fields and views may grow
  without forking the record.
- **A start is not a plan without an end.** A `start_on` later than `due_on` is refused at
  the write ([0094](./0094-priority-and-dates-are-fields.md)). A `start_on` with no
  `due_on` is allowed — "started, no end yet" is a real state — and the Gantt draws that
  row with no bar: a view never repairs a date, and never invents the end the record lacks.

### The four readings

- **Board** — the board's own strip of columns, over issues and pulls. Its columns and
  card positions are the board's records (0085); the view reads them and adds no column,
  no card and no second way to move one. `?board=<id>` names which board when the
  repository has more than one. The rail's filters narrow the cards in place; a filter
  never adds or removes a column, because "Done" is a column whether or not anything in it
  matches.
- **Backlog** — the issues with no milestone and no `start_on`, in one line each, with
  priority and due date visible. The order is priority (urgent, high, medium, low, unset
  last), then due date (soonest first, unset last), then newest number. It is a reading of
  the fields, not a stored rank: a rank would be a second schedule, and the one thing a
  backlog must not do is disagree with the issue. A due date alone does not take an issue
  out of the backlog — a deadline is not a plan.
- **Issues** — the console's list, unchanged: the dense rows, the selection and the record
  pane beside them. `?selected=<n>` opens a record, as it does today.
- **Gantt** — a horizontal date range, grouped **by milestone**. A milestone is a record
  with a title, a due date and an order the store already answers; an assignee is a list,
  and an issue may have two, so grouping by assignee would either draw an issue twice or
  choose one the reader did not. A bar runs from `start_on` to `due_on`; an issue with only
  a `due_on` is a **point** on that day, because a bar would draw a beginning the record
  does not have.
- **State is the record's own.** Open, closed and draft keep the colours and words the
  record pane uses; closed work is drawn only when the state filter includes it. A view
  never invents a state or a date to make a picture.

### A calendar is not one of the four

A month grid of due dates was the first candidate and is not adopted. It is a second time
surface: its own range, its own month navigation, its own empty state and its own way of
clipping a span at a month's edge, all saying what the Gantt already says with one axis.
A calendar also cannot carry a start..due span honestly — a bar that crosses a month
boundary is cut in two and the reader has to reassemble it. The Gantt is the time axis of
this tracker; the calendar belongs to a calendar product.

### What is refused

- **Cycles, iterations and sprints.** There is no iteration record, no carry-over ritual
  and no burnup chart. A milestone is the only grouping, and it already exists.
- **Capacity planning.** No hours, no per-person allocation, no "who is overloaded". The
  store has no estimate field and this decision does not add one.
- **Drag-to-reschedule across a team.** A bar is not a handle. Moving one would be a write
  to two fields on one issue, and the mock draws no affordance for it; when it is offered
  it is one audited write per issue, never a multi-record gesture.
- **A second scheduling model.** The two dates and the milestone are the model. There are
  no baselines, no critical path, no dependency solver, and no view-owned schedule that a
  Gantt could show instead of the issue.
- **Saved, shared or subscribed views**, per-view permissions, and report builders. A
  bookmark is the personalisation, and the URL is the share.
- **A view table or a copy of the rows.** The list is read on every request
  ([0018](./0018-ui-is-an-api-client.md)); a view is one more arrangement of that answer.

## Consequences

- One list query powers four arrangements. A filter fix, a permission rule or a new field
  lands in all of them at once, and there is no second source to drift.
- The board's page and the board's view read the same records: the view is the board
  reached through the console, not a second board. A card moved on either is moved on both
  because there is one row.
- The date window is one more filter on the list endpoint next to `state`, `labels`,
  `assignee` and `milestone`. A client that can ask for a list can ask for a range.
- There is nothing to migrate beyond the issue fields and no rows to clean up when a
  repository is deleted. Deleting a milestone removes its group from the Gantt because the
  issue's membership is what the group reads.
- A view cannot be personalised by the server. Two readers with the same URL see the same
  arrangement, which is the point of a shareable address.
- A date is not a promise: `due_on` is a field, not a deadline the system enforces. Nothing
  turns red on its own; the Gantt shows the day, the reader decides what it means.
