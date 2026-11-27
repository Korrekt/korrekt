# 0103 — A suggestion is read, then applied

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The roadmap's GitLab list named the last review gap: "Suggested changes that apply
themselves." A thread resolves and a reply joins it ([0100](./0100-a-review-thread-is-a-conversation.md)),
a comment may name a range ([0101](./0101-a-comment-may-name-a-range.md)), and a proposed edit
was still read as prose.

Two things had to be decided: what a proposal _is_, and what applying one costs. A proposal
could be a field on the comment, which the API would validate and the console would draw.
It could be a fenced block in the body, which is what GitLab and GitHub already write and
read. Applying could be a branch of its own, a pull request against the head, or one commit
on the head branch.

## Decision

- **The fence is the format.** A comment body may carry one ```suggestion fenced block; its
  lines, joined by `\n`, are the replacement. That is the block GitHub and GitLab write, so
  the same comment posted by `glab`, by a GitHub client or by this console means the same
  thing here, and no client has to learn a Korrekt field.
- **Reading is pure and separate from applying.** `suggestionOf` is the whole format: the
  first `suggestion` block is the proposal, a second is left out of the words as well (one
  comment proposes one change, and the first wins so an edit cannot silently repoint a
  proposal somebody already read), a block inside a longer fence is an example of one, and a
  fence that never closes proposes nothing. The text outside the fence is the comment's
  words, so the console draws the reasoning and then the edit. A comment with no line has
  nowhere to put an edit and carries none ([0101](./0101-a-comment-may-name-a-range.md)).
- **The anchor is the comment's range.** `start_line..line`, inclusive, 1-based — a
  suggestion written on a range replaces the range, and one written on a line replaces the
  line. Nothing else about where it lands is stored, because a position in a diff would be a
  second copy of an anchor that already exists.
- **Applying is one commit on the head branch, never a force-push.** It goes through
  `commitOnBranch`, the same contents path a browser edit uses (0007, 0020), so branch
  protection refuses a direct write to a protected branch exactly as it does for an edit, an
  executable bit or symlink survives, and the commit is a compare-and-set on both the branch
  tip and the blob that was read. The message is `Apply suggestion from @<author>` and names
  the file and range; the author is whoever applied it, and the suggestion's author is the
  one the subject thanks. `POST /repos/{owner}/{repo}/pulls/{number}/suggestions/{comment}/apply`
  answers GitHub's commit document, the shape `PUT /contents` already answers with.
- **What is refused, and as what.** A comment on another pull, a comment carrying no
  suggestion, a base-side anchor (the head has no such line), a closed or merged pull, a
  head in another repository (0049; the gate refuses the same shape), a file no longer in the
  head, and a range past the end of the file: 422 with a sentence naming which. A protected
  branch answers 409 from the contents path, unchanged.
- **A head that moved is refused only when the anchor moved under the comment.** When the
  comment came with a review, the review records the head it saw; if the branch is no longer
  there, the same lines at the old commit must still be those lines, or the apply is refused
  as ambiguous. A comment posted on its own records no head, so there is nothing to compare
  and it is applied at the branch as it stands — the blob compare-and-set still refuses a
  file that changed between the read and the write. Recording the head on every comment is a
  later decision, and it is the one that would let this rule be exact for both.
- **The apply is audited as `review.suggestion`.** The commit lives in Enroute, so the record
  follows it rather than sharing its transaction: 0038 names the writes where the pair is one
  transaction, and a commit written by the substrate is not one of them. A failed record fails
  the request, so an apply is never silent.

## Rejected

- **A `proposal` field on the comment.** A second format no other forge reads, and a body
  that says one thing to GitHub and another to us.
- **Applying on a proposal branch or a second pull request.** GitHub applies to the branch
  under review, and a proposal branch here _is_ the head. A second pull request would need a
  review of an edit to a review.
- **Force-pushing the head to drop the suggestion commit.** That is the one operation
  branch protection exists to refuse, and a suggestion is an ordinary commit.
- **Multi-file suggestions.** One block names one anchor; a proposal that spans files has no
  anchor to be written on.

## Consequences

- The console draws the replacement as the framework's added diff rows, numbered from the
  anchor, under the comment's words and inside the thread; a writer also gets
  `Apply suggestion`, and a reader sees the proposal and no control.
- A suggestion-only comment (no words) is still a thread: the console keeps it on its
  proposal rather than dropping it for having an empty body.
- The roadmap's last review gap closes: a proposal is read _and_ applied, and what applying
  costs is one commit that a reviewer can revert like any other.
