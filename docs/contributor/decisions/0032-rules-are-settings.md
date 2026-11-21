# 0032 — Approval rules are settings, not a file

- **Status:** Accepted (supersedes the file format in [0027](0027-approval-model.md))
- **Date:** 2026-11-21

## Context

A rules file in the repository is versioned with the code and reviewable, but it
is a second authority: it needs a parser, it can change the rules that govern its
own merge, it differs per branch, and parse errors surface at merge time.

## Decision

Rules are rows in the store, edited in the repository's settings page and through
the API, and validated when written. There is no file in the repository.

## Consequences

- An unknown team, a count below one, or a pattern that cannot match is refused
  with a message rather than accepted and discovered later.
- Policy changes leave no commit; the audit log is the record of who changed what.
- A broken rule cannot accumulate silently, because it cannot be saved.
