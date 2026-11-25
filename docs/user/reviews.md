# Reviews and approvals

A pull request is approved by people, not by a number. What is required depends on
which files it changes.

## Approving

Open the pull request, choose **Approve**, and — if you are eligible for more than
one requirement — choose **Approving as …**. That choice matters: one approval
satisfies one requirement, never two.

If you are eligible for both `Frontend` and `Projectlead`, you pick one. The other
waits for someone else, even if you are the obvious person for both. That is the
point of having two requirements.

## What counts

- Approving requires being eligible for a requirement. A requirement names people
  or teams; anyone named can approve, whether or not they can merge.
- The person who opened the pull request can approve it. Nothing excludes them.
- Distinct people are counted. One person cannot fill two slots with two clicks.
- Some requirements are **requested but optional**: their reviewers are asked,
  their approval is welcome, and their absence does not block.

## When approvals are dismissed

A new push dismisses approvals for the requirements whose paths it changed, and
keeps the rest. If someone approves `docs/` and then a commit touches only `src/`,
the docs requirement stays satisfied.

This can be switched off per repository by an administrator.

## Seeing what is missing

The merge box lists each requirement, who can satisfy it, and which approval
attached to which requirement. A requirement that nobody can satisfy says so
instead of pretending it is satisfied.

## Reviewing code

A review is one of three states: comment, approve, request changes. All three are
recorded, exported and shown in the conversation. Only an approval counts toward a
requirement.

## Requesting changes

Request changes when the code must not merge as it stands. While the request stands, the
pull does not merge where the branch requires a review: the merge box names you, and the
pull page shows a banner above the conversation. Where the branch requires no review the
request is shown and does not block.

The request is lifted when you approve — or when somebody with write access dismisses your
review with a message that is kept in the record. A new push does not lift it: a push
carries the branch's existing approvals forward, so lifting it there could merge code
nobody reviewed. Dismissing does not revive an earlier verdict, so review again rather
than expect an old approval to count.

Review comments attach to a file and a line, on the old or the new side, and can reply
to each other. Multi-line ranges and applicable suggestions are not offered.
