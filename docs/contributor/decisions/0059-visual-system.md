# 0059 — One ruler, one type scale, colour roles only

- **Status:** Accepted
- **Date:** 2026-11-21
- **Amended:** 2026-11-22 — strong values, primary yellow, one icon library

## Context

Interface drift does not come from a bad choice; it comes from many small
per-page ones — an 18px gap here, a second grey there, a one-off font size.

## Decision

The interface uses a single spacing ruler, a single type scale, and a fixed set of
colour **roles** (ground, surface, ink, muted, line, primary, link, state,
danger) rather than usable colours. The values are strong and saturated; a state
never becomes a grey tint and a primary action is never a second blue. Pages
compose components; they do not introduce values.

Icons are likewise not a per-page drawing: the product names a glyph from one
Lucide library on a 24px grid, and product words such as `open` and `pull` are
aliases of a library icon.

## Consequences

- Any new value is a change to the framework, reviewed once, visible everywhere.
- The specification and its reference implementation live in
  [`docs/contributor/design/`](../design/README.md).
- The one primary action is strong yellow with ink text and no border. Yellow
  cannot be link text on white (1.26:1), so links and focus use strong blue.
- Yellow cannot mark a selected row or tab on paper — it fails contrast — so
  selection uses ink on paper and in both themes. On the black masthead the
  current tab uses the yellow underline, where it clears 14:1.
- A destructive action is a quiet, named row action; solid red is reserved for
  the confirmation, never for a row.
- Avatars use a maximum-saturation duotone palette; the silhouette carries identity,
  not a muted tint.
- Dark values are not pastel tints of the light values: they are the same strong hue at a
  lightness that clears contrast on the dark ground.
- Icons ship with their ISC licence in
  [`docs/contributor/design/LUCIDE-LICENSE.txt`](../design/LUCIDE-LICENSE.txt).
