# 0115 — A GraphQL mutation records and announces what the REST route records

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

The GraphQL subset exists for `gh`, and its mutations were written ad hoc: each resolver
resolved its node, wrote the record and answered. REST does more than that. Closing an
issue emits an `issues` webhook, notifies the author and mentions the body's people;
submitting a review answers the request, removes the reviewer from the waiting list,
satisfies an approval requirement, writes `review.submit` to the audit log and emits a
`pull_request_review` webhook.

So the same fact came out differently depending on its transport. A pull request closed
over GraphQL never told a webhook subscriber; an approval sent by `gh pr review --approve`
created a review row and satisfied nothing, because a requirement is counted from
satisfaction rows (0030) and that code path was never run. Nothing failed loudly: the
mutation answered success.

This is the failure mode [thread-writes.ts](../../../src/api/v3/pulls/thread-writes.ts) was
written to prevent for review threads, and the audit helper already states for records:
"Sharing this function is what keeps the two from drifting into two audit formats." The
rule wants a name and a scope.

## Decision

A write's consequences are part of the write, and there is one implementation of them.

- **GraphQL is a second transport, not a second product.** For a given change, the audit
  row, the notification, the mention, the webhook and the approval evidence are the same
  ones the REST route for that change produces.
- **The shared code is a module, not a copy per caller.** Announcements live in
  `src/api/announce.ts`; submitting a review — the record, the capacity it answers, the
  waiting list it clears, the satisfaction, the audit row and the announcement — lives in
  `src/api/v3/pulls/submit-review.ts`, beside `thread-writes.ts` for the same reason.
- **A mutation takes at least the gate its REST route takes.** `requireWrite` is that
  gate (`core.ts`); closing, editing, commenting and reviewing over GraphQL are refused for
  a caller REST refuses. A review is included because an approval is evidence for a rule,
  and a reader must not be able to manufacture it.
- **A mutation refuses what its REST route refuses.** The same inputs meet the same
  validation — a head with nothing the base contains is not a pull request, whichever
  client asked — because the two tiers describe one product, not two.
- **Announcements run after the record is durable.** The audit entry stays in the write's
  transaction where the store can pair them (0013, 0038); a notification is advisory and
  may not fail the thing it describes (D26).

## Consequences

- `gh pr review --approve` satisfies approval rules, with the same capacity choice and
  the same one-approval-per-person rule as REST.
- A webhook subscriber sees the same events whichever client made the change, and a
  mention in a GraphQL-created issue or pull request reaches the person named.
- `requestReviews` is implemented rather than a silent no-op, and `inReplyTo` joins the
  thread it names instead of being dropped.
- Read-only callers lose GraphQL mutation paths they should never have had; the REST
  routes always refused them.
- `tests/api/graphql-parity.test.ts` performs each operation through both tiers in
  separate fixtures and compares notifications, webhooks, audit rows and satisfaction
  rows, so a future divergence fails a test rather than a deployment.

## Rejected alternatives

- **A GraphQL middleware that announces every mutation.** It cannot know the fact: the
  webhook action, the people to notify and the requirement an approval answers are decided
  by the change, not the request.
- **Duplicating the calls in each resolver.** That is the state this record replaces; the
  copies disagreed the first time one path learned something the other did not.
- **Answering GraphQL mutations by calling REST internally.** It would carry REST's
  authentication context and response shape into the resolver, and the audit row would
  name the wrong request (no IP or agent, a different actor path). The shared service is
  the smaller seam.
