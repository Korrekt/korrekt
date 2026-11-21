# 0050 — Proposal branches live at `refs/heads/pr/<user>/<branch>`

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

`refs/pr/…` is a cleaner namespace, and it breaks ordinary Git behaviour: default
fetch only follows `refs/heads/*`, checkout needs an explicit refspec, and
Enroute's `CreateCommit` refuses anything outside `refs/heads/`, so a maintainer
could not commit onto a proposal.

## Decision

Proposal branches are ordinary branches under `refs/heads/pr/<user>/<branch>`.
They are fetched, checked out and listed as branches; the UI groups them
separately, and protection rules must never match `pr/*`.

## Consequences

- `git fetch`, `git checkout` and server-side commits work normally.
- Proposal branches are visible in branch listings unless the UI filters them, so
  it filters them.
- The owner segment is the account handle at creation time and never changes.
