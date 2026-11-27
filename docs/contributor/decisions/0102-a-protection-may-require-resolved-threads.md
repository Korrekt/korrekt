# 0102 — A protection may require resolved threads

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

[0100](0100-a-review-thread-is-a-conversation.md) gave a line comment a conversation and a
resolution, and said plainly that resolution is not a gate by itself. Both forges we answer
to make it one on request: GitLab's "All threads must be resolved", GitHub's "Require
conversation resolution". A repository running a design review wants the question about line
9 answered before the branch moves; a repository that does not must not be handed a gate it
never asked for.

Three questions had to be answered first.

**Where does the flag live?** On the pull it would be a per-request setting: either the
author decides whether their own conversations matter, which is not a policy, or somebody
sets it on every request by hand. On a review it would be a verdict, and a reviewer's "LGTM"
is not a statement about somebody else's question. Protection is where a branch already
states what a merge waits for — required approvals, team rules, required checks (0034, 0076) — so the flag joins them. It is optional on the record and absent means off, so a rule
written before it existed keeps its behaviour and needs no migration.

**What is counted?** Threads, by root. A resolved root closes its whole conversation and a
reply carries no resolution of its own (0100), so counting every unresolved row would count a
three-reply conversation as four things to do. The gate groups with `threadsOf`, the same
function the console draws with, so the refusal cannot name a thread a reader cannot see.

**Is it a review requirement?** No. It is listed with the requirements because that list is
where a merge states what it waits for, and it is shaped like an approval requirement so the
pane draws it with its neighbours; but no review answers it, and it never makes reviews
required. A branch that asks for this and no approvals still asks nothing of the review
form, and `reviewDecision` stays the reviews' answer alone.

## Decision

- **`requireThreadResolution` is a branch protection flag.**
  `PUT /repos/{owner}/{repo}/branches/{branch}/protection` accepts
  `require_thread_resolution`; the rule answers it under GitHub's name
  (`required_conversation_resolution.enabled`) and under ours; the change is audited as
  `protection.update` in the same transaction as the rule (0013).
- **The merge gate refuses an unresolved conversation**, after the approvals refusal and
  before the required-checks refusal, with `state: "blocked"` and reason `"threads"`. The
  sentence counts the open threads and names up to three anchors — `2 review threads are
unresolved: src/hooks/reasons.ts:9-12, src/verify.ts:14` — then "and N more", because a
  reader needs a place to go, not a census.
- **A pull with no threads, or with every thread resolved, passes.** A resolved root with
  replies under it is a closed conversation.
- **The requirement row is listed** with the approval requirements, met or unmet, and is
  never offered as a capacity a review may choose.

## Consequences

- The gate's order is now behind, hold, approvals, threads, checks, and the order decides
  which sentence a blocked merge shows first. Approvals come first because they are the older
  promise and the sentence a maintainer has always read; checks come last because a required
  check is about the head, and a head that moves re-runs them, while a conversation stays
  open across pushes. The fact least likely to change on its own is read before the one a new
  push rewrites.
- GraphQL's `mergeStateStatus` answers `BLOCKED` for it as GitHub does, not `UNKNOWN`: the
  head is up to date and the objects a squash merge needs are here.
- Resolution is still a writer's act and still audited (0100); this adds no permission and no
  new record.
- A pull whose base branch moves to a rule that requires resolution is gated on the next
  read: the gate reads the rule, not the pull.
