# 0114 — A column is a decision, not a fact the forge already records

- **Status:** Accepted
- **Supersedes:** the ladder of [0113](./0113-a-status-is-a-fact-about-the-issue.md)
- **Date:** 2026-11-28

## Context

0113 chose a ladder from a list of words a person might say about an issue, which is how every
tracker ends up with nine columns and five of them stale. The owner's correction was the
sharp one: `Untriaged` is not a stage of work, it is the untriaged category — and the sheet had
drawn it as a second column beside an untriaged one.

Three rules follow, and they decide the list rather than taste doing it:

1. **A column is a decision somebody makes, never a fact the forge already records.** A column
   that duplicates a recorded fact will disagree with it, and the reader will believe the
   column.
2. **Every column needs an action that moves a card out of it.** A column nobody can leave is
   a graveyard, and graveyards are how boards stop being read.
3. **The default is the honest one.** A new issue lands in exactly one column, and that column
   means "nobody has judged this yet".

## Decision

**Six columns a person moves a card between, and one the system fills.**

> **Corrected the same day, before any of it was built.** This record first derived
> `In review` from an open pull request. Not every issue has one: a support ticket goes into
> review when a person asks someone to confirm the outcome, and an ops task or a design
> decision is reviewed with no code anywhere. Deriving the column therefore hid the column
> from exactly the work that most needs it — so `In review` is the sixth decision, and only
> `Done` remains derived. The correction strengthens the first rule instead of bending it:
> a column is a decision, and "this is done, please confirm" is one of the most human
> decisions there is.

| Column          | Moved by                       | Why it exists                      |
| --------------- | ------------------------------ | ---------------------------------- |
| **Untriaged**   | nobody; the default            | filed, not judged                  |
| **Not now**     | a person, deciding against     | kept, not lost                     |
| **Todo**        | a person, saying yes           | someone owns it, work not started  |
| **In progress** | the owner                      | being worked                       |
| **On hold**     | the owner, with a reason       | paused, and the reason shows       |
| **In review**   | a person: "done, please check" | confirmation, with or without code |
| _Done_          | derived: the issue is closed   | one answer to "finished"           |

- **The third column is `Todo`**, not "Committed": the owner's word, and the one a reader of
  this forge has already met. It is the only column every issue passes through, so it should
  need no definition.
- **`Untriaged` is the untriaged default**, and there is no separate "untriaged" column. An issue
  with no status is drawn in `Untriaged`, because that is what having no status means.
- **`Not now` is not a variant of `Untriaged`.** Untriaged is "we have not decided"; Not now is "we
  decided against, for now". Deleting the difference loses the reason a Maybe pile survives.
- **`Investigating` is not a column.** Nothing observable separates it from In progress — both
  mean one person is looking — so it is a label.
- **`In review` is one column for every kind of work.** For a code issue it holds a card whose
  pull request is under review; for a support ticket it holds one waiting for the reporter's
  confirmation; for an ops task, for a decision. One word, because the decision is the same in
  all three cases: _the work is done and someone else must confirm it_.
- **`QA` is not a separate column**, and neither is "awaiting review" as distinct from review.
  Two columns would split the same question — "has someone confirmed this?" — by which tool
  the work happens to live in.
- **The forge may move a card into `In review` when a pull request opens, and may not do it
  instead of the field.** A pull is a hint that the column is the likely truth; the field
  stays the record, so an issue without a pull can be in review and a pull can be open on an
  issue that is not yet ready to be checked.
- **On hold must name why.** The reason is a note or an existing dependency (0110); a card may
  not sit there silently.
- **`Blocked` is not a column either.** A blocked card is still Todo or In progress, so
  the question "who is on it" keeps an answer. Being blocked is the dependency relation, drawn
  as a badge and offered as a filter.

**The stored vocabulary is five words, because `Untriaged` is absence.** `not_now`, `todo`,
`in_progress`, `on_hold`, `in_review` — and an issue with no status at all is drawn in
`Untriaged`. `Done` is `state: "closed"`. Nothing stores the word "maybe", so there is no way
for a record to claim to be untriaged and triaged at once.

## Consequences

- Dragging a card writes the issue's status, which is the one field (0113's store shape still
  stands: a fixed vocabulary on the record, boards as filters, cards as ordering).
- One column cannot be dragged into or out of by hand — `Done` — and the UI must say why
  rather than letting the drag fail: closing the issue is what puts a card there.
- The vocabulary is six words, not seven, and adding a sixth needs an argument that it is a
  decision a person makes and the forge does not already record.
