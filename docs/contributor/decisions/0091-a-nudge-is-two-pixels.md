# 0091 — A nudge is two pixels, a gap is not

- **Status:** Accepted (extends the scale in [0059](0059-visual-system.md))
- **Date:** 2026-11-26

## Context

[0059](0059-visual-system.md) locks one spacing ruler: 4, 8, 12, 16, 24, 32, 48, 64. The
design README says a gap not on the scale is an offset, and offsets are bugs. Twenty-two
`margin`/`padding` declarations in `framework.css` still wrote literal pixels where the
scale had no step: pill and inline-code padding, icon and checkbox nudges, the rail title
and scoped labels, and the search field's icon clearance.

They are not one problem. Some are already on the scale and merely written as numbers. Some
are component padding that drifted to 5, 6 or 10px. Some are optical: a glyph, icon or
checkbox two pixels down so its line matches the text beside it. A 4px step is the floor for
rhythm; it is too coarse for the last two pixels of optical alignment.

## Decision

- **`--s0: 2px` is an optical step.** It aligns a glyph, icon, checkbox, or the inset of a
  two-pixel track. It is never a gap between components, never section rhythm, and never a
  substitute for `--s1` when a component genuinely needs air.
- **Five, six and ten pixels become four, eight, or a composition.** Component padding snaps
  to `--s1` or `--s2`; the search field's 40px icon clearance is
  `calc(var(--s6) + var(--s2))`; the scoped rail's indent is `--s5`.
- **One pixel remains only where a border or a hairline is compensated.** The primary
  button adds 1px to its padding because its border is 1px; `.visually-hidden` uses -1px to
  keep a clipped element out of flow; `.subtab` overlaps a hairline by -1px; `.key` is a
  keycap; the editor toolbar's 1px gap separates two controls. Each is named in the guard
  test with its reason, not treated as a precedent.
- **The gap rule is the same rule.** The five literal `gap` values are tokenized where a
  token exists; the toolbar's 1px separation is the one exception.
- **A test enforces it.** Every `margin`, `padding` and `gap` value in `framework.css` must
  be `0`, `auto`, a `var(--sN)`, a `calc()` of those, or one of the named exceptions. A
  literal pixel value fails `bun test`, so the holes cannot return one component at a time.

## Consequences

- Pills, inline code, the rail title, scoped labels and the search field move by 1–2px.
  Each was read in its mock and in both themes; the mocks link `framework.css`, so they moved
  with the product.
- The documented scale is 2 (optical), 4, 8, 12, 16, 24, 32, 48, 64. The 2px step licenses
  optical alignment, not a 2px rhythm any more than `--s8` licenses a 64px one.
- An optical nudge can still be the wrong answer: the test says the value is on the scale, not
  that the component is aligned. That remains a judgement for the mock and the QA card.
