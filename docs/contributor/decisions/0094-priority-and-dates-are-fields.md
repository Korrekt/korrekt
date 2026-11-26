# 0094 — Priority and dates are fields, and a subtask's parent is a relation row

- **Status:** Accepted (extends [0082](0082-a-dependency-is-one-row.md) and
  [0093](0093-a-subtask-is-a-normal-issue.md))
- **Date:** 2026-11-26

## Context

The chosen tracker subset asks for a priority, a due date and — because the calendar and
Gantt views are next — a start date, and [0093](0093-a-subtask-is-a-normal-issue.md) asks
for the parent relation. Every neighbouring product answers the first half with a
custom-field engine, and that is exactly the JIRA data model this product refuses, in the
same written way [0092](0092-no-ldap-no-saml.md) refuses a directory bind: a capability the
others have, declined once and on the record, rather than half-built.

Three questions had to be answered together because each answer constrains the others: what
a priority is, what a date is, and where a parent lives.

## Decision

- **Priority is one of four fixed words:** `low`, `medium`, `high`, `urgent`. It is a field
  on the issue, absent when unset — there is no stored `"none"`, so a record cannot claim a
  rung the ladder does not have, and clearing it is one `delete`.
  - Not a custom field. A custom field is a schema a person edits at runtime: it forks every
    list, filter, board, notification and API shape, and it would undo the one-record-shape
    promise 0082 and 0093 rely on.
  - Four words, not a per-repository vocabulary. A fixed ladder is what makes the value
    sortable, filterable and drawable the same way in every repository, and four rungs is
    what the work actually ranks by.
- **Dates are dates.** `start_on` and `due_on` are `yyyy-mm-dd` on the wire; the store keeps
  seconds at UTC midnight, the unit `MilestoneRecord.dueOn` already uses.
  - A timestamp would claim a time of day nobody set, and a deadline written as
    `23:00Z` would read as the previous day to everyone west of UTC. A day is the fact.
  - A start after the due date is refused (422), on the record the patch would leave behind
    rather than on the request, so setting one end is judged against the other end stored.
- **The parent is a relation row, in 0082's shape**, id'd by the child: a child has at most
  one parent, so "who is my parent" is one lookup and "who are my children" is a filter over
  these rows — never a scan of the issues.
  - Same repository; the target is an existing issue and not a pull request; not itself; a
    parent that is already a child is refused, and so is an issue that already has children:
    either would put a child one level deeper, and a deeper tree is a later decision that
    must not be taken by accident.
  - Adding, moving and removing the relation are audited (`issue.parent`) in the same write
    as the row, as a dependency is.
  - The parent's facts show progress — `1 of 2` closed — computed from the children the
    relation names, so the number is a count of rows, not of issues.
- **REST accepts and answers the four keys on the issue**, and the children at
  `GET /repos/{owner}/{repo}/issues/{number}/subtasks` (number, title, state, priority,
  due date). **These are Korrekt's own keys.** GitHub has no priority, no due date and no
  parent on an issue, so a client that does not know them ignores them and the shape `gh`
  reads is unchanged ([0009](0009-ghes-presentation.md)); no GraphQL field is added, because
  nothing `gh` sends needs one.
- **The console draws priority as a word ranked by weight**, not as a state pill: colour in
  this framework means state ([0059](0059-visual-system.md)), and urgency is not a state. A
  date reads as the day; an unset end is said in words rather than drawn as an empty slot.

## Consequences

- No migration: priority and the dates live in the issue's own JSON, and the parent is a new
  kind in the store's generic records table.
- A subtask is a normal issue (0093), so it appears in lists, search, boards and feeds
  unchanged, and the list serializer answers the new fields for every row — nothing has to
  learn a second shape.
- Deleting an issue removes every row that names it — the one where it was a child and the
  ones where it was a parent — each through the audited write, before the delete is
  recorded. A child is orphaned, not deleted, because a subtask is work in its own right;
  a deleted parent leaves its children top-level rather than linking to a number that no
  longer resolves. This is stricter than 0082's dependencies, which still leave their rows
  behind; the parent relation cannot afford that, because the parent's progress counts
  those rows.
- Filters and ordering by priority, and the calendar and Gantt views, are not part of this
  change: the fields are stored, drawn and answered, and the views remain the roadmap's next
  items. Changing the ladder's words, or allowing a deeper tree, needs a new decision that
  supersedes this one.
