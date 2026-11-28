# 0093 — A subtask is a normal issue with a parent reference

- **Status:** Accepted; the same-repository clause is lifted by [0110](./0110-a-relation-names-both-repositories.md)
- **Date:** 2026-11-26

## Context

Plane, Linear and Kaneo show subtasks, and the obvious implementation is a second kind of
record: an issue type, a checklist row, or a separate collection with its own number
sequence. Korrekt has one fixed issue shape and refuses issue types (see the roadmap's
**Not planned**). A second kind would fork every list, search, board, notification and
permission path, and a parent could not be read by the same query as its children.

## Decision

- **A subtask is an issue.** It lives in the same repository, takes a number from the same
  sequence, and appears in the same lists, search and boards as any other issue.
- **The relation is one direct parent.** A child names its parent; the parent lists its
  children and shows progress ("1 of 2"). Adding or removing the relation updates both ends
  and is audited, like a dependency (0082). A deeper tree is a later decision, not a second
  type.
- **A subtask is work, not a checklist item.** It has its own title, body, labels, assignee,
  priority, due date and conversation. Checking off the parent is not what completes it.
- **No issue type, no second collection, no second number sequence.** "Subtask" is a word
  for the relation, not a kind.

## Consequences

- Search, boards, notifications and the API keep one record shape. A query that finds an
  issue also finds its subtasks.
- The parent and child must be in the same repository, as first written.
  [0110](./0110-a-relation-names-both-repositories.md) lifted that: a subtask may live where
  the code it concerns does, and the relation names both repositories.
- The UI can show a subtask count and progress from one relation, and a child can link back
  to its parent without a second lookup.
- This is a model decision; views and fields can grow without changing the record kind.
