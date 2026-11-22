# 0038 — An audit write failure fails the request

- **Status:** Accepted (replaces fail-open)
- **Date:** 2026-11-21

## Context

The old design wrote audit records to a file and continued when the write failed,
on the argument that a full disk should not become an outage. With a replicated
store that argument weakens: the audit row and the mutation can be one
transaction, so "the audit write failed" means "the mutation could not be
recorded" in the same failure domain.

## Decision

Every mutating action writes its audit record in the same transaction as the
mutation. If that transaction fails, the request fails and reports the failure.

## Consequences

- There is no such thing as a successful mutation with no record.
- A store that cannot accept writes refuses writes entirely, which is honest and
  is what a replica without a leader must do anyway.
- Read paths are unaffected; the deployment degrades to read-only rather than to
  unauditable writes.

## Where the pair is atomic, and where it is only ordered

The transaction covers review state and the credentials a request mints:
repositories, topics, protection, approval rules, reviews, merges, token
revocation. Those are the writes where "it happened but nothing says so" would
be indistinguishable from an unauthorised change.

Identity events — passkey registration, provider links, email codes — record in
their own write, behind the identity service's storage API. Converting them would
mean threading a second statement through every method of that service for
records that name one subject and are read by that subject. What matters there
is order: the record is written **before** the credential is handed over, so a
failure leaves the browser signed out instead of signed in and unrecorded.
