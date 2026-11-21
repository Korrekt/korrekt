# 0023 — Search is FTS5 in the store

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

The earlier design scanned an in-memory projection, O(n) per query, because there
was no index. With a relational store the index exists.

## Decision

Repository, issue and pull-request search use SQLite FTS5 inside rqlite, with
GitHub's qualifiers compiled into SQL. A separate search service is rejected: it
is another stateful service to back up and keep consistent.

## Consequences

- Search scales with the data instead of degrading per record.
- rqlite's bundled SQLite must have FTS5 compiled in; this is verified in the
  pinned image before the feature relies on it.
- Code search remains path-and-content scanning with caps, and is not an index.
