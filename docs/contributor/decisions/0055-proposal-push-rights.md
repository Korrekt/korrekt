# 0055 — Who may push to a proposal branch

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Without an answer, a maintainer cannot fix a typo or rebase for a contributor
without asking them; with an unrestricted answer, a contributor's branch is no
longer theirs.

## Decision

The person who opened the branch and repository maintainers may push to it. Nobody
else. There is no per-pull-request toggle to grant others.

## Consequences

- Maintainers can make good-faith edits, which is what lets a nearly-good change
  land.
- A contributor cannot lock maintainers out, and a maintainer's push is visible in
  the branch history and the audit log.
- Other contributors make their case with review comments and their own branch.
