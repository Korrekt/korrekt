# 0059 — One ruler, one type scale, colour roles only

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Interface drift does not come from a bad choice; it comes from many small
per-page ones — an 18px gap here, a second grey there, a one-off font size.

## Decision

The interface uses a single spacing ruler, a single type scale, and a fixed set of
colour **roles** (ground, surface, ink, muted, line, accent, danger) rather than
usable colours. Pages compose components; they do not introduce values.

## Consequences

- Any new value is a change to the framework, reviewed once, visible everywhere.
- The specification and its reference implementation live in
  [`docs/contributor/design/`](../design/README.md).
- Accent yellow cannot mark a selected tab on white — it fails contrast — so
  selection uses ink, which the framework encodes.
