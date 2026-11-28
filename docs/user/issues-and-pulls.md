# Issues and pull requests

## Issues

An issue has a title, a body written in markdown, labels, a milestone, assignees
and a conversation. References like `#12` link, and the console records the ones a
body or comment names.

A pull request's title or body may close an issue when it merges: write `fixes #12`,
`closes: #12` or `resolved #12`, and a list after one keyword (`fixes #1, #2`) is closed
too. Only the pull's own text counts — a comment that says `fixes #12` is a remark, not an
instruction — and only issues in the same repository are closed. A reference to another
repository, or to a number that is a pull request, is left alone.

The console's rail filters by state and by label; the bar's filter narrows the rows
you are looking at by text. The list API takes GitHub's parameters — `state=`,
`labels=`, `assignee=`, `creator=`. The `is:`/`label:` qualifier syntax belongs to
[search](./search.md), not to a repository's issue list.

## Templates

A repository may carry `.github/ISSUE_TEMPLATE/*.md` and `.github/PULL_REQUEST_TEMPLATE.md`.
The new-issue form offers the issue templates as a picker and fills in the one you choose —
its body, and the title or labels its front matter names; the new-pull form starts with the
pull request template's text. Nothing is required: a repository without templates opens an
empty form, and you can edit whatever a template prefilled.

## Dependencies

An issue can say it is **blocked by** another issue, and the blocker shows what it is
**blocking**. Both facts are the same relation, so adding or removing one changes both
records. Dependencies order work; they do not hold a merge — that is what the review
requirements and checks do.

The blocker may live in another repository, written `owner/name#12`; an issue in this
repository is still just `12`. A subtask works the same way: a child may name a parent in
another repository, which is how a board in one place can track the work that lives with
the code. You need to be able to read the repository at the other end to name it, and the
relation is drawn on both issues only for readers who can read both — anything else would
say a number from a repository they cannot open. Either end may remove the relation.

## Reactions

Issues, pull requests and comments take emoji: the summary line under a record shows what
people chose, and the smiley menu adds or removes your own. Clicking the same emoji twice
removes it. Reactions are not notifications — nobody is mailed or subscribed by one.

## Signed commits

A commit can be signed, and a signature is worth something only if the key that made it is
on file. Register your public keys at `/settings/keys` — an armored GPG public key, or an
SSH key line for `git -c gpg.format=ssh` — and commits signed with the matching private key
show **Verified** on the commit page and in the history, naming the account the key belongs
to. A signature that does not check out shows **Unverified**; an unsigned commit shows
nothing, because most are.

Verification covers RSA and Ed25519 keys, in both formats. A key using another algorithm
registers but verifies nothing, and a signature made with a key nobody registered stays
unverified rather than being guessed at.

## Boards

Every issue carries a **status**: Not now, Todo, In progress, On hold or In review. A new
issue has none yet, and that absence is the **Untriaged** column — nobody has judged it. **Done**
is not a status: an issue is done when it is closed, and closing it is what puts its card
there.

`/board` draws the seven columns over every issue you can read; a repository's console draws
the same columns narrowed to that repository at `?view=board`. Seven columns fill the window,
and below 1100 px the same strip scrolls sideways. A card names its repository, its first
label, its priority and its age; past two weeks the age becomes `ignored N d` in the warning
ink, because a card nobody has moved is what the board exists to show. A card assigned to you
is ringed.

A card moves by being dragged, or by being focused and moved with the Left and Right arrow
keys. Either way it writes the issue's status through the issue's own repository, so the
board is a reading of the issue list rather than a second record, and a write returns to the
board you were reading. The issue's own edit form carries the same field, so the status can be
set without a pointer. Dropping a card into **Untriaged** clears the status; **Done** takes no
drop, because closing the issue is the only way in. Within a column a card keeps the order the
repository's board record stored, and otherwise the card that has waited longest comes first.

**Group by repository** puts one lane per repository above the same columns, each with its
open count; it is a query parameter (`?group=repo`), so a grouped board is a link. The filter
strip is the console's search dialect — `repo:`, `topic:`, `label:`, `assignee:@me`,
`is:`/`state:` and free text — so one query narrows the list and the board alike.

An organisation's board is still its own project record with its own columns
(`/groups/:group/projects`); a repository's boards are read by whoever can read the repository
and changed by whoever can write it, and a card is always an issue or a pull request, never a
free-form note. Personal boards do not exist.

## Pull requests

A pull request is a head branch against a base branch. Anything with a head can
open one: a branch you can push to, or a proposal branch someone else owns.

The page shows the conversation, the commits, the changed files, the checks, and
the requirements that must be satisfied before merging.

## Branches for a pull request

If you have write access, push a branch and open a pull request from it. If you do
not, use a proposal branch — see
[Contributing to a project](./proposals.md).

## Drafts

A draft pull request requests no reviewers. Marking it ready is a deliberate act,
and it is when people are asked to look.

## Merging

Squash only. The result is one commit whose tree is exactly the reviewed head, on
top of the target branch. The target must be an ancestor of the head; if it is not,
update your branch and push again rather than expecting a silent rebase.

A pull request can also be closed without merging, which deletes a proposal branch
and leaves a normal branch alone.

## Review requests

Request a review from a person or a team. Teams expand to their members; a team
review is satisfied by one member unless the policy says otherwise.

## What blocks a merge

Approvals, required checks, and a mergeable diff. The page names each unmet
condition; `gh` can only show the subset GitHub's fields carry.
