# 0076 — A request for changes holds the merge

- **Status:** Accepted
- **Date:** 2026-11-25

## Context

A `changes_requested` review was stored, exported over REST and GraphQL, and drawn in the
conversation, and then the merge gate ignored it: `src/policy/approvals.ts` counted
approvals and nothing else. A forge whose promise is review cannot merge through a hold —
the reviewer who asked for changes is exactly the person the merge is waiting on.

Two questions had to be answered before the gate could read it.

**What clears a hold?** GitHub's answer is that the reviewer's own later approval clears
it, and a maintainer may dismiss the review with a message. A new push does _not_ clear
it. That last point is not pedantry here: [0037](0037-targeted-dismissal.md) carries the
floor's approvals across a push, so clearing a hold on push would let a commit nobody
reviewed merge on an approval written against its predecessor. Keeping the hold is the
failing-closed reading of "a person raised an objection to this code".

**When does it block?** A hold is a review verdict, not a branch setting. Enforcing it on
every branch would give a repository that requires no review a gate it never asked for,
so it blocks only where a review requirement applies to the pull: the legacy branch rule's
required count or team rules, or a blocking per-path requirement that matches the diff
([0034](0034-rule-evaluation.md)).

## Decision

1. **The newest decisive review per reviewer is their verdict.** `approved` and
   `changes_requested` decide; a `commented` review does not replace either. The pull's
   author's own reviews are ignored, as they are for approvals.
2. **A hold blocks the merge where a review requirement exists** for the pull. Where no
   requirement applies it is shown — in the conversation, the merge fact and
   `reviewDecision` — and not enforced.
3. **It is cleared by** that reviewer's later approval, or by a maintainer with write
   access through GitHub's dismissal route (`PUT
/repos/{owner}/{repo}/pulls/{number}/reviews/{review_id}/dismissals`), which requires a
   message that is kept with the review. A dismissal ends the verdict and does not revive
   an earlier one, so the reviewer has to review again.
4. **It is reported wherever the merge is.** The gate names the reviewers ("Changes
   requested by @bob; merging waits for their approval or a dismissal"); REST answers
   `review_decision` on the single-pull and merge reads; GraphQL answers `reviewDecision`;
   and the pull page shows a banner above the conversation with the dismissal control for
   a maintainer.

## Consequences

- The merge box, REST, GraphQL and the merge queue cannot disagree: they all read
  `mergeability()`, which is where the hold is evaluated.
- A dismissal is an audited mutation (`review.dismiss`), written in the same transaction
  as the review record, and the review keeps its verdict alongside who lifted it, when
  and why.
- A dismissed approval stops counting. A reviewer who changes their mind after a
  dismissal writes a new review; the dismissed record stays in the conversation.
- `reviewDecision` is `APPROVED` when required reviews are satisfied, `REVIEW_REQUIRED`
  when they are not, and `CHANGES_REQUESTED` while a hold stands — the same three words
  GitHub's enum uses, independent of whether a check is also failing.
- The legacy branch-protection model answers the same rules, so a deployment that has not
  turned approval rules on does not lose the gate on upgrade.
