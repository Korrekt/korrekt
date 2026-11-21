# 0006 — Enroute owns repositories; Korrekt owns their metadata

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute creates and deletes repositories and holds their refs and objects. A
forge needs settings, ownership, descriptions, visibility, issues, reviews and
everything else that is not Git data.

## Decision

Existence and refs live in Enroute. Metadata, lifecycle and policy live in the
Korrekt registry, and the two are reconciled: a repository Korrekt knows about
must exist in Enroute, and creation is an explicit Korrekt operation.

Visibility has four levels:

| Level          | Who can read                          |
| -------------- | ------------------------------------- |
| `public`       | anyone, including anonymous callers   |
| `internal`     | any signed-in account on the instance |
| `organisation` | members of the owning organisation    |
| `private`      | explicitly granted people and teams   |

The API reports `organisation` as `private`, because GitHub has no fourth level
and clients would not understand one.

## Consequences

- A push cannot create a repository: an unknown key answers `DENIAL_NOT_FOUND`
  (see [0010](0010-push-never-creates.md)).
- Deleting a repository is a two-step operation: registry first, then Enroute, so
  a failure leaves a repository that can be retried rather than orphaned objects.
- `internal` and `organisation` are Korrekt extensions; on GitHub they would be
  `internal` and `private`.
