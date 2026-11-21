# 0060 — The masthead is two rows

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A forge header must answer two questions at once: where am I in the product, and
what am I looking at inside this repository. One row either mixes them or drops
one.

## Decision

Row one carries identity and global navigation. Row two carries the current
context — repository, page sections, and actions scoped to what is on screen.

## Consequences

- Global and contextual navigation cannot be confused, and the second row can
  change without the first moving.
- On narrow screens the second row collapses first, because context is more
  local than identity.
- Colour is not the only signal; the active section is indicated by weight and
  underline as well.
