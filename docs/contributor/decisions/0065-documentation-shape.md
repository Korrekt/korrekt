# 0065 — How the documentation is organised

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

The previous documentation was a numbered set of monoliths that mixed decisions,
operations and a phase plan. Decisions changed; the documents did not.

## Decision

- The repository **README** is written for someone who has just found the project:
  what it is, why it exists (the manifesto), what state it is in, and where to read
  more.
- **`AGENTS.md`** states the rules that bind any contributor or agent working here.
- **`docs/`** holds everything operational — installation, configuration,
  administration, operations, CI, API compatibility, the roadmap — and is rendered
  as the documentation site ([0063](0063-docs-site.md)).
- **`docs/contributor/decisions/`** holds one file per decision, in Nygard form, numbered from
  0001, including the ones that were rejected and superseded.

## Consequences

- A decision can be cited by number from code and reviews.
- Rejected decisions stay on disk with a status, so the reasoning is not re-litigated
  from memory.
- The index in `docs/README.md` is the single place that decides what the site shows.
