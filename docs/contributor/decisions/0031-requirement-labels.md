# 0031 — Requirements are labelled from team and path

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

"Approving as …" needs a name per requirement. Requiring an explicit label on
every rule adds a field to keep in sync; deriving it always produces something.

## Decision

A requirement's label is derived from the approver's display name plus the path,
with the path omitted when the team appears once. An explicit `label` may be set
when the derived name is unclear.

## Consequences

- Nothing extra to write in the common case.
- Two requirements from the same team on different paths remain distinguishable.
- The label is presentation only; identity is the row id.
