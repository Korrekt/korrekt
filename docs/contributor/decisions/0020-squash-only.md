# 0020 — Merging is squash-only

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute's only commit primitive writes a commit from path changes on top of a
branch tip. It cannot create a two-parent merge commit or rewrite a contributor's
commits, so merge-commit and rebase-and-merge strategies are not expressible.
GitHub itself lets a repository disable those methods, so squash-only is real
GitHub behaviour.

## Decision

A merge produces one squash commit whose tree is the reviewed head's tree. The
repository's allowed-methods setting offers only squash. A request for
`--merge` or `--rebase` is refused with GitHub's own "not allowed on this
repository" error, never silently converted.

## Consequences

- The target must be an ancestor of the head; a stale branch is refused with
  "update the branch and push again", not rebased silently.
- The squash preserves file modes by reading raw tree objects, which is
  object-format parsing rather than wire protocol.
- Trunk history stays linear, and what was reviewed is what lands.
