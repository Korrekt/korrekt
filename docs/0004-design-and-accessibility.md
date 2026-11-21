# 0004 — Design and accessibility

- **Status:** living document. Update it when a token, a component or a check changes.
- **Applies to:** every page in `src/web`. `src/web/public/app.css` is the single
  stylesheet; there is no framework and no build step (D22).

The canonical visual contract, its tokens, component catalogue and the mocks the product is
measured against live in [`docs/design/`](design/README.md). This document records the
accessibility measurements and the decisions behind them; where the two disagree, the
framework wins and this file is corrected.

## The look

Monochrome field, one signal colour, thick rules, square corners. It reads as a tool,
not a dashboard: black and white do the work, yellow says "this is the thing".

| Rule | Value | Why |
|---|---|---|
| Signal colour | Yellow 9 `#FFE629` | The only saturated colour. Used for the current section, the primary action and "pressed" states. |
| Surfaces | White, and `#0A0A0A` / `#141414` in dark | No gradients, no soft shadows. |
| Borders | 2px minimum, 3px for current-state rules | A 1px rule disappears at 200% zoom and on a projector. |
| Corners | 0 radius, enforced with `border-radius: 0 !important` | Part of the identity; also removes a class of inconsistent components. |
| Type | 16px body, 15px chrome, 12px floor, unitless line-height | Below 12px, small caps in the mono face stop being readable. |

## Tokens and measured contrast

Contrast is measured against the surface the text actually sits on. Ratios are WCAG 2.x
values; the requirement is 4.5:1 for normal text, 3:1 for large text and for the
boundaries that identify a control (1.4.11).

### Light

| Pair | Ratio | Use |
|---|---|---|
| `--text` `#171717` on `--bg` `#FFFFFF` | 17.93:1 | Body copy |
| `--ink` `#0A0A0A` on `#FFFFFF` | 19.80:1 | Headings |
| `--muted` `#525252` on `#FFFFFF` | 7.81:1 | Secondary copy |
| `--faint` `#737373` on `#FFFFFF` | 4.74:1 | Timestamps, placeholders |
| `--accent` `#0D74CE` on `#FFFFFF` | 4.77:1 | Links |
| white on `--success-solid` `#218358` | 4.72:1 | Public badge, open state, added lines |
| `--danger` `#CE2C31` on `#FFFFFF` | 5.21:1 | Destructive actions |
| `--on-brand` `#0A0A0A` on `--brand` `#FFE629` | 15.65:1 | Primary buttons, current tab |
| `--control` `#767676` on `#FFFFFF` | 4.54:1 | Input, select, textarea and button borders |
| `--focus` `#0A0A0A` | 19.80:1 | Focus ring |

### Dark

| Pair | Ratio | Use |
|---|---|---|
| `--text` `#F5F5F5` on `--bg` `#0E1116` | 17.35:1 | Body copy |
| `--text` `#F5F5F5` on `--surface` `#131820` | 16.33:1 | Copy inside cards |
| `--text` `#F5F5F5` on `--surface-2` `#181E27` | 15.36:1 | Table heads, rails |
| `--muted` `#A3A3A3` on `--surface` `#131820` | 7.06:1 | Secondary copy |
| `--accent` `#5EB1EF` on `#0E1116` | 8.11:1 | Links |
| white on `--success-solid` `#218358` | 4.72:1 | Badges stay on the darker green; the bright `#30A46C` is text-only |
| `--danger` `#FF6369` on `#0E1116` | 6.52:1 | Destructive actions |
| `--control` `#8F8F8F` on `#131820` | 5.51:1 | Control borders |
| `--focus` `#FFE629` | 14.08:1 | Focus ring |

The dark ground is `#0E1116`, not `#000000`: a pure-black page leaves the black masthead
with nothing to be darker than, so the header stops reading as a bar. Depth comes from the
three surfaces (`#0E1116`, `#131820`, `#181E27`), not from shadows.

Two consequences worth remembering:

- **Yellow is never text on white.** `#FFE629` on white is 1.26:1. The current tab is a
  yellow *fill* with ink text, not a yellow underline, for the same reason: an underline
  would be a 1.26:1 indicator.
- **The bright green is for text on a dark surface, the dark green is for fills.** White on
  `#30A46C` is 3.16:1 and fails; on `#218358` it is 4.72:1. `--success` (text) and
  `--success-solid` (fill) are separate tokens, and it is dark mode where their values
  differ, so this cannot drift.

## Keyboard and focus

- The first focusable element on every page is **Skip to content**, which moves focus to
  `<main id="content" tabindex="-1">`, not merely the scroll position.
- Focus is visible everywhere: a 2px `--focus` ring with 2px offset. Dark mode uses the
  yellow ring; light mode uses ink.
- `:target` carries `scroll-margin-top: 6rem` so the sticky header never covers the
  element an anchor names (2.4.11).
- Every control is at least 24x24 CSS px (2.5.8); the default button is 40px tall and an
  input is 44px.
- Nothing requires a pointer. Disclosure widgets are native `<details>`, filters are
  links, and every form posts without JavaScript — including the theme switch, which is a
  form that a script merely makes instant.
- Verification is `PageHeader`/`StatusMessage`-free of traps and disclosures: `role="status"`
  announces "saved" without stealing focus; errors the person must act on stay inline
  next to the field.

## Icons and chrome

- **There is no icon package.** Hono and `graphql` are the only runtime dependencies (D8,
  D22), and an icon library would arrive with a thousand shapes the product will never use.
  `src/web/icons.tsx` holds the set: sixteen-unit grid, 1.75 stroke, square caps, no
  rounding — the same language as the 2px rules.
- **An icon is never the only label.** It is `aria-hidden`; the name comes from the link's
  text or a `visually hidden` span inside it ("Notifications", "Switch to light theme",
  "Create new"). The bell is the only textless control in the header, and it keeps the
  name in the accessibility tree.
- State marks inside tables (the open circle, the check, the cross) stay as type: they are
  read as characters, they colour with `currentColor`, and they scale with the row.

## The header

The shell is GitHub's shape, with our own furniture:

| Position | Control | Why |
|---|---|---|
| Left | logo, then search | Search is the one thing people reach for first |
| Right | **Create** menu (`+`), Issues, Pull requests, Groups, bell, account menu, theme | "New" was a link to *new repository*, which is a lie: the menu offers repository, issue and group, and each is a page that can explain itself |
| End | theme switch | A display preference should be one click from every page |

- The create menu is a `<details>`: it opens with a click or the keyboard, and every entry
  is a plain link, so it works with scripts blocked.
- **New issue** is a chooser page (`/new/issue`) because an issue has no meaning outside a
  repository. It lists only repositories the viewer can push to, and says how many were
  left out because they are archived.
- **New group** is a page (`/groups/new`), not a disclosure on the list: the list page
  keeps a single button, and the page explains the requirement when the viewer has no
  claim that can create one.
- The account menu carries "Your repositories" and "Your groups" before the settings
  entries, because those are destinations, not configuration.
- The account avatar is the same image the rest of the product uses — the uploaded face or
  its content-hashed tile — never a letter in a box. The shell reads the version hash from
  the store (synchronously, and tolerantly: a route with no store still renders) so a new
  upload appears in the header immediately.

## Structure

- One `<h1>` per page, set by `PageHeader`; sections use `<h2>`.
- Landmarks: `header`, `nav aria-label="Account and workspace"`, `main`, `footer`, and the
  repository tab strip and Issues sub-nav as labelled `nav` elements with
  `aria-current="page"` on the current link.
- Code listings use `<table role="presentation">`: the rows are lines, not data.
- Forms always render a visible `<label>`; placeholders are examples, never the label.
- Status is never colour alone: the merge box, the review state and the issue state all
  carry words.


## Console view

The console is a *view*, not a page: the same route with `?view=console`, and the same
content seen differently. Three panes on one screen — navigation rail, the records, the
selected record — plus a 26px status line. It is inspired by an editor's discipline (fixed
side columns, dense rows, each pane scrolls itself) without being an editor.

- Selection is a query parameter, not client state: `?selected=42` renders the list and the
  record together, so the view works without JavaScript, a link to a record is shareable,
  and the list never disappears while you read.
- Rows are 36px: state, number, title, labels, then author and age. A dozen fit on a laptop
  without scrolling.
- The status line reports state — what is selected, how many, which filter — and carries
  keyboard hints. It never carries decoration.
- Under 75rem the right pane drops, under 54rem the rail drops; the record is still readable
  because it is a normal page at that point.
- The view switch lives in the page bar, not in the masthead: it changes this page, not
  where you are.

## Command palette

`Ctrl/⌘ K` or `/` opens one overlay from any page. It is server-rendered markup and the
filtering is local, so it opens instantly and cannot fail on a slow API. Items link to
places and actions; arrows move, Enter follows, Escape closes. The header carries a button
for people who have not learned the shortcut.

## Generated avatars

The fallback face is one closed superformula curve, cut one or two times by rotated copies
in the background colour. The seed picks both the palette and one of five parameter
families — plain carve, many petals, sharp, soft lobes, double carve — so a list of people
has range rather than one silhouette repeated. Each family is gated on radial spread: a
curve that comes out a disc, or a set of spider legs, is re-rolled.

Two flat colours, both from the login's seed, no core and no ring. The carve is the whole
composition. At 24px the silhouette survives and the carve becomes a notch, which is what
keeps a table readable. The algorithm is duplicated in `src/web/avatar.ts` and
`docs/design/mocks/avatars/avatar-systems.js`; both must change together.

## Theme

The look is defined twice — once for `prefers-color-scheme: dark` and once for
`[data-theme="dark"]` — because a person may choose a theme that disagrees with their
operating system.

- **One source of truth:** the `korrekt_theme` cookie (`light`, `dark`, or absent for
  System). The server renders it as `<html data-theme>`; `Settings → Appearance` writes it
  through a form, and the switch in the header writes the same value.
- **The header switch is a form first.** It posts `theme` and a `next` path, so it works
  with scripts blocked; `next` is refused unless it is a path on this host (an absolute
  URL would be an open redirect).
- **The one script in the product** upgrades that switch: it flips `data-theme` and the
  cookie in place, so the page does not reload, and it reads `matchMedia` when the choice
  is System — the server cannot know what the operating system decided.
- **Every dark rule needs both guards.** A bare
  `@media (prefers-color-scheme: dark) { … }` would keep a dark-only style — border
  colours, the auth panel — when someone on a dark OS picks Light. Write
  `:root:not([data-theme="light"])` inside the media query and repeat the rule under
  `:root[data-theme="dark"]`, as the tokens do.
- The header switch is labelled by what it does ("Switch to light theme"), not by the
  state it is in; the icon is decorative and swaps with the theme in CSS, so a stale label
  is impossible before the script runs.

## Motion

The rotating slogan on the login screen stops under `prefers-reduced-motion: reduce`, and
its accessible name stays the static "Correct, we build.". No other page animates. Any
new animation must do the same or not ship.

## How to check a page

1. `bun check && bun test`.
2. Load it in the preview harness, light and dark, at 1280px and 390px.
3. Tab from the top: skip link first, then header, then the page; every stop has a visible
   ring and a sensible order.
4. Set the browser zoom to 200% and confirm no clipped text and no horizontal scroll.
5. Check every new colour pair against the table above, on the surface it actually sits on.
6. Confirm that removing colour still leaves the state legible in words.

## What was verified

Checked against the fixture harness on twenty pages — home, profile, repository, board,
issue, pull request, labels, milestones, groups, team, settings, notifications, search —
at 1024px, 390px and 320px, in both themes:

- exactly one `<h1>` per page;
- no image without an `alt`, no button or link without an accessible name, every visible
  field labelled (the only unlabelled inputs are `type="hidden"`);
- no horizontal scroll at 320px (which is 400% zoom on a 1280px window); rendered
  markdown scrolls inside the README card, so a wide table or an unbroken command line
  cannot push the page sideways;
- measured text contrast: body 17.93:1, headings 19.80:1, links 4.77:1, white on the
  green badge 4.72:1, current tab 15.65:1 in light; 19.26:1, 9.01:1, 4.72:1, 15.65:1 in
  dark;
- the skip link moves focus into `<main>` rather than only scrolling to it, and the next
  Tab shows a solid 2px ink focus ring (yellow in dark mode).

## Known limits

- The repository tab strip scrolls horizontally at 320px; it is a labelled nav, so a
  keyboard user can still reach every tab.
- On a phone the header wraps to three rows and stops being sticky, because a wrapped
  sticky header would cover a fifth of the screen. The account name is hidden below
  560px; the avatar keeps the menu.
- The theme is a per-browser cookie, set from the header switch or Settings →
  Appearance, with System as the default. There is no per-account preference, so signing
  in on a new browser starts at System.
- Published avatar URLs carry the content hash, so a replaced image is a new URL. An
  uploaded image below 32×32 is refused: it passes every format check and renders as a
  coloured block.
