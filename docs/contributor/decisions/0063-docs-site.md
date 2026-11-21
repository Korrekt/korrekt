# 0063 — Documentation is served by the instance

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Documentation that lives only in the repository is documentation nobody reads at
the moment they need it: they are looking at a screen, wondering what a setting
does. Every mature forge ships its documentation at `/docs`.

## Decision

The markdown under `docs/` is rendered as a documentation site at `/docs/…` by the
application itself.

- Pages ship **inside the image**, so what you read matches the version you run.
- Navigation is an **explicit index** in `docs/README.md`; the site renders from it.
- The site is readable **without signing in**.

## Consequences

- Upgrading the instance upgrades its documentation, and an air-gapped instance
  still has it.
- Editing navigation is editing one file, reviewed like any other change.
- Rendered markdown is escaped and links are allowlisted, exactly as user content
  is; documentation is not a trusted-HTML path.
