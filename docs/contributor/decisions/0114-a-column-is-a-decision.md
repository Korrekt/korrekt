# 0114 — A column is a decision, not a fact the forge already records

- **Status:** Accepted
- **Supersedes:** the ladder of [0113](./0113-a-status-is-a-fact-about-the-issue.md)
- **Date:** 2026-11-28

## Context

0113 chose a ladder from a list of words a person might say about an issue, which is how every
tracker ends up with nine columns and five of them stale. The owner's correction was the
sharp one: `Maybe?` is not a stage of work, it is the untriaged category — and the sheet had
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

**Five columns a person moves a card between, and two the system fills.**

| Column          | Moved by                     | Why it exists                     |
| --------------- | ---------------------------- | --------------------------------- |
| **Maybe?**      | nobody; the default          | filed, not judged                 |
| **Not now**     | a person, deciding against   | kept, not lost                    |
| **Committed**   | a person, saying yes         | someone owns it, work not started |
| **In progress** | the owner                    | being worked                      |
| **On hold**     | the owner, with a reason     | paused, and the reason shows      |
| _In review_     | derived: an open pull exists | the forge already knows           |
| _Done_          | derived: the issue is closed | one answer to "finished"          |

- **`Maybe?` is the untriaged default**, and there is no separate "untriaged" column. An issue
  with no status is drawn in `Maybe?`, because that is what having no status means.
- **`Not now` is not a variant of `Maybe?`.** Maybe? is "we have not decided"; Not now is "we
  decided against, for now". Deleting the difference loses the reason a Maybe pile survives.
- **`Investigating` is not a column.** Nothing observable separates it from In progress — both
  mean one person is looking — so it is a label.
- **`QA` is not a column.** A fix under test has an open pull request with a review state; a
  column would be a second copy of a fact the pull request already records. `In review` is
  derived from that pull and is read-only: a card leaves it by the pull being merged or closed.
- **On hold must name why.** The reason is a note or an existing dependency (0110); a card may
  not sit there silently.
- **`Blocked` is not a column either.** A blocked card is still Committed or In progress, so
  the question "who is on it" keeps an answer. Being blocked is the dependency relation, drawn
  as a badge and offered as a filter.

## Consequences

- Dragging a card writes the issue's status, which is the one field (0113's store shape still
  stands: a fixed vocabulary on the record, boards as filters, cards as ordering).
- Two columns cannot be dragged into or out of by hand, and the UI must say why rather than
  letting the drag fail. A derived column that accepts a drag would immediately contradict the
  pull request or the closed state.
- The vocabulary is five words, not seven, and adding a sixth needs an argument that it is a
  decision a person makes and the forge does not already record.
