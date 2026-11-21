# Issues and pull requests

## Issues

An issue has a title, a body written in markdown, labels, a milestone, assignees
and a conversation. References like `#12` link, and closing keywords
(`fixes #12`) close on merge.

Filters work the way they do on GitHub: `is:open`, `label:bug`, `assignee:@me`,
and combinations. They are the same filters the API accepts.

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
