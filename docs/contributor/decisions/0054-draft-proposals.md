# 0054 — A proposal branch is a draft pull request, 1:1

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

If a branch exists with no pull request, and a pull request exists with no branch,
the two disagree. If the first push creates a ready-for-review pull request, every
work-in-progress commit requests reviewers.

## Decision

The first push to a proposal branch creates a **draft** pull request, one per
branch. The author or a repository administrator promotes it to ready for review.
Later pushes update the same pull request and never reset its draft state.

## Consequences

- Steps 1:1, so closing, merging and deleting cannot get out of sync.
- Drafts request no reviewers, which is also the spam barrier.
- Optional requirement approvers are only requested once the pull request is ready.
