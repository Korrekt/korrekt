# 0056 — Closing a proposal deletes its branch

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

With a 1:1 mapping between branch and pull request, something has to own the
lifecycle. Leaving closed proposals' branches behind fills the quota with junk;
keeping them locked leaves branches nobody can push.

## Decision

Closing a proposal pull request deletes its branch. Merging deletes it too.
Re-contributing means pushing the branch name again, which creates a fresh draft
pull request.

## Consequences

- No branch without a pull request, no pull request without a branch, and no closed
  junk counting against the quota.
- Reopening a closed pull request is not possible; the conversation remains, and a
  new pull request links to it.
- Nothing is lost: the commits are on the contributor's machine, and the closed
  pull request keeps the discussion.
