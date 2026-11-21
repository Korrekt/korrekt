# 0027 — Approvals are per-path requirements

- **Status:** Accepted (file-based format superseded by [0032](0032-rules-are-settings.md))
- **Date:** 2026-11-21

## Context

GitHub's code ownership cannot express what teams actually ask for: a change to
`frontend/` needing one frontend approval _and_ one lead approval. GitHub keeps
one ownership set per file — last matching line wins — and requires a single
code-owner approval, so the two requirements collapse into one.

GitLab can express it with sections and per-section counts, but its syntax
(`[Section][3]`, `^`, `!`) needs a reference page to explain.

## Decision

Approval requirements are per-path, each with an approver set, a count, and a
mode. An "owner" means **review authority over a path**, never merge rights.

The initial design put the rules in a `.korrekt/APPROVERS` file. That was
rejected: rules are settings, validated on write, in the store
([0032](0032-rules-are-settings.md)).

## Consequences

- "One from frontend, one from projectlead" is expressible.
- Approval state is a list of requirements, each satisfied or not, which is what
  the merge box, the API and the audit record all show.
- Nothing here is paywalled, unlike the GitLab features that inspired it.
