# 0037 — A push dismisses only the approvals it invalidates

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Approvals that survive an arbitrary push can end up covering code nobody
reviewed. Dropping every approval on every push punishes a commit that touched
only the changelog.

## Decision

A push dismisses approvals for requirements whose paths the push changed, and
keeps the rest. The behaviour can be disabled per repository.

## Consequences

- Each requirement remembers the commit it was approved against, so the
  comparison is against the diff since then.
- Reviewers see which requirements were reset and why.
- Protecting the rules themselves still needs a rule on the settings path, which
  is why policy changes are audited.
