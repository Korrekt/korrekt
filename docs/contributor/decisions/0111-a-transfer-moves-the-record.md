# 0111 — A transfer moves the record, and only the record

- **Status:** Accepted
- **Date:** 2026-11-28
- **Related:** [0078](./0078-closing-keywords-close-on-merge.md) (numbers are allocated, never
  reused), [0085](./0085-a-board-is-a-strip-of-columns.md),
  [0088](./0088-an-organisation-may-own-a-board.md),
  [0110](./0110-a-relation-names-both-repositories.md)

## Context

Cross-repository relations let a board in one repository track work that lives in another,
but the record itself still cannot move. Filing an issue in the wrong repository is the most
common triage mistake there is, and the answer today is "close it here, open it again there",
which loses the number, the conversation, the files and who was assigned.

A transfer touches more than one record: the issue, its comments, the reactions on both, the
files on both, the cards that point at it, and the relation rows that name it — every one of
which lives in a different collection. It also has to be a single step, because a half-moved
issue is worse than a mistitled one.

## Decision

**The issue moves; the repositories' own facts are matched, not carried.**

- The record keeps its identity: title, body, state, lock, author, assignees, priority, the
  dates, the timestamps, and its whole conversation — comments, reactions on the issue and on
  each comment, and every attached file.
- It takes the **target repository's next number**. The source number is not reused because
  numbers come from a counter that only goes up, so nothing else can ever be handed it.
- **Labels and the milestone are matched by name in the target.** A label with the same name
  is kept, one without is dropped, and a milestone is matched by title or cleared. Carrying a
  number into a repository whose label 3 means something else would relabel the issue
  silently, which is the one outcome worse than losing a label.
- **Relation rows follow the issue** (0110): every row naming the old end is rewritten to the
  new one in the same transaction. A dependency someone recorded, or a subtask's parent, is a
  decision a person made; losing it because the record moved is not a trade, it is a bug. A
  subtask whose parent moves therefore becomes a cross-repository subtask, which 0110 allows.
- **Cards follow only on an organisation board** (0088): a card there already names its
  repository, so it is rewritten. A card on a board owned by the source repository is removed
  — that board belongs to a repository the issue has left, and a card for an issue the board's
  repository does not own is a lie in a column.
- **Text is not rewritten.** A body or comment that says `#12` keeps saying `#12`; a reference
  in text is what a person wrote, and editing it would make the record claim words nobody
  wrote. The old number resolves to nothing, and that is what happened. A notification raised
  before the move names the repository it was raised in for the same reason.
- **Write on both ends is required** — the issue leaves one repository and arrives in another,
  and both are changed. Unlike a relation (0110) this is not a cross-reference: it is a
  mutation of two repositories, and the owner of the target chooses what its numbers mean.
- **The copy names where it came from.** The record written in the target carries
  `transferredFrom: {scope, number}`, which is both the "transferred from" the issue shows and
  the thing that makes the move repeatable: a second attempt recognises its own copy instead
  of creating a second issue and spending a second number.
- One `issue.transfer` audit record naming both ends and the number each side had.

## Consequences

- A client that cached the old URL gets a 404, and the response of the transfer names the new
  one. There is no redirect: a redirect would have to be a permanent record mapping a dead
  number to a live one, and the store has no such table — the honest 404 costs a search.
- **The move is not one transaction, and the order is chosen so the failure mode is a
  duplicate rather than a loss.** The store commits per collection, so the steps are: create
  the record in the target, move the conversation and the rows that name the issue, delete the
  source, then write the audit record. A crash between steps leaves the issue in both places —
  visible, identifiable by `transferredFrom`, and finished by repeating the transfer. The one
  thing it cannot do is leave the issue in neither.
- Comments keep their authors and timestamps; nothing is re-attributed to the person who
  performed the transfer, who appears only in the audit record and in the two conversations'
  record of where the issue came from.
- Transferring is for issues. A pull request belongs to the branch it came from, and moving one
  is a different decision about refs and proposals.
