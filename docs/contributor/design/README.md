# Korrekt design framework

The visual contract for the product, and the reference implementation of it. One stylesheet,
one script, plain HTML mocks, no build step.

- **View it:** open [`index.html`](index.html) in a browser, then
  [`mocks/components.html`](mocks/components.html).
- **Status of the framework:** complete for the surfaces the product has today.
- **Status of the product:** partially implemented — see [`STATUS.md`](STATUS.md). The
  framework is the source of truth; where the app differs, the app is wrong.

---

## Decisions this framework locks

| Question           | Answer                                                                                               | Why                                                                                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ground             | White `#FFFFFF`; dark `#0E1116`                                                                      | Pure black gives the black masthead nothing to be darker than.                                                                                                      |
| Corners            | Square everywhere except fields (4px) and badges (pill)                                              | Rounded cards read as a generic component kit, not a forge.                                                                                                         |
| Header             | Black in both themes, two rows, 64px + 48px                                                          | The sign-in's black panel, carried inside.                                                                                                                          |
| Identity colour    | Yellow `#FFE629` — the K, the current section, one primary action in a view                          | It is the sign-in's one accent; using it elsewhere would dilute it.                                                                                                 |
| Action/link colour | Blue `#1B4DD6` on white, `#7BA2FF` on dark                                                           | Yellow cannot be link text on white (1.26:1).                                                                                                                       |
| State colours      | Green open/healthy, purple closed, violet merged, amber warning, red failure                         | State is never decoration.                                                                                                                                          |
| Avatars            | One superformula generator, five parameter families chosen by the seed, one or two background carves | One envelope gave one silhouette; five give a field range. Each family is gated against both discs and spider legs. No core, no ring: the carve is the composition. |
| Console default    | Console on wide screens for issues and pulls; page view below 75rem                                  | The console is for working; the page is for reading one thing.                                                                                                      |
| Density            | Dense 36px rows by default, Comfortable 44px as a setting                                            | Console for triage, comfortable for reading.                                                                                                                        |
| Typeface           | System UI stack, no webfont                                                                          | Bundle weight buys nothing on a self-hosted forge.                                                                                                                  |

## Principles

1. **Colour means something.** Ink for structure, blue for action and links, yellow for
   identity, four hues for state. If a colour is decorative, remove it.
2. **One measure.** Body 16px, controls 40px, dense rows 36px, one spacing scale. A gap not
   on the scale is an offset, and offsets are bugs.
3. **Components own their space.** Page content never sets margins. `.title`, `.section`,
   `.card`, `.list` each carry their own rhythm, so pages cannot drift apart.
4. **Density with air.** Rows are tight; sections are not. Crowding is a failure of grouping,
   not of spacing.
5. **A claim carries its consequence.** Copy states the fact and what follows from it
   ("Squash and merge is disabled on main. Protection requires a linear history.").
6. **Accessibility is a gate, not a polish pass.** Contrast, focus and target size are
   checked before a component ships.

## Tokens

### Colour

| Token           | Light     | Dark      | Use                                 |
| --------------- | --------- | --------- | ----------------------------------- |
| `--paper`       | `#FFFFFF` | `#0E1116` | Page ground                         |
| `--surface`     | `#FFFFFF` | `#131820` | Cards, panes                        |
| `--surface-2`   | `#F5F6F8` | `#181E27` | Heads, rails, status bar            |
| `--ink`         | `#11161C` | `#F0F3F7` | Titles, rules                       |
| `--muted`       | `#57606C` | `#A8B2BF` | Secondary copy                      |
| `--line`        | `#DFE3E8` | `#252C36` | Rules                               |
| `--line-strong` | `#C6CCD4` | `#333B47` | Control borders                     |
| `--brand`       | `#1B4DD6` | `#7BA2FF` | Links, primary buttons              |
| `--mark`        | `#FFE629` | `#FFE629` | The K, current section, one primary |
| `--open`        | `#137A48` | `#58CE8F` | Open, healthy, merged               |
| `--shut`        | `#8A4BB5` | `#C39BEF` | Closed                              |
| `--merged`      | `#7A3FD0` | `#B18CF5` | Landed                              |
| `--warn`        | `#A5610A` | `#F0B45E` | Attention                           |
| `--fail`        | `#BF2233` | `#FF8794` | Refused, broken                     |

Contrast is specified and measured in
[`../decisions/0059-visual-system.md`](../decisions/0059-visual-system.md). The gate:
4.5:1 for text, 3:1 for control boundaries, and no indicator carried by yellow on white.

### Type

| Step    | Size / weight | Use                             |
| ------- | ------------- | ------------------------------- |
| Display | 34 / 700      | Marketing and empty states only |
| `h1`    | 26 / 700      | Page title                      |
| `h2`    | 22 / 700      | Section title                   |
| Record  | 19 / 650      | Detail pane title               |
| Row     | 17 / 650      | List title                      |
| Body    | 16 / 400      | Copy, prose                     |
| Control | 15 / 500–650  | Buttons, meta, rail             |
| Dense   | 14 / 400      | Dense rows, hints               |
| Micro   | 13 / 700 caps | Eyebrows, table heads           |
| Mono    | 13–14         | Hashes, numbers, code           |

Nothing clickable is smaller than 14px. Numbers are tabular wherever they align. `font-feature-settings`
stays default; no letter-spacing except the +0.07em on uppercase eyebrows.

### Space, radius, border, shadow

- Space: 4, 8, 12, 16, 24, 32, 48, 64. Section rhythm: title → 8 → subtitle → 16 → content.
- Radius: `0` by default. `4px` on inputs and selects. `999px` on pills and dots. Nothing else.
- Border: one weight, `1px solid var(--line)`; a strong border is `var(--line-strong)`.
- Shadow: only on overlays (palette, menus). Cards do not float.
- Motion: 120ms on hover, 180ms on pane changes; respect `prefers-reduced-motion`.

## Layouts

### Page

A single column, max 1360px, 24px gutters, 24px top and 64px bottom. Header (64+48), page head
(title, lede, actions), then sections. `page__head--rule` draws the one rule that separates
the title block from the content.

### Desk

- `desk`: 248px rail, fluid content, 300px facts.
- `desk--two`: fluid content, 320px facts.
- `desk--filters`: 240px filter rail, fluid content.

Facts collapse first (1180px), then rails (900px), and the content keeps its measure.

### Console

The console is a _view_, not a page: the same route with `?view=console`.

- Grid: 244px rail, fluid records, 380px record; 26px status bar across the bottom.
- Rail 30px rows; records 36px rows; record pane sections headed at 36px.
- Selection is `?selected=<id>`. The list stays; the URL is the state.
- Rails drop at 75rem, the whole thing becomes the page view at 54rem.
- The status bar reports: selection, counts, filter, keyboard hints. It never decorates.
- Used on issues, pull requests and files. Any page with a stable list can adopt it.

### Profile

The person is a 300px column (avatar, name, bio, facts), the work is the remaining two thirds
(pinned, open pulls, contribution activity). The column is sticky above 860px.

### Settings

240px rail of groups (`Account`, `Access`, `Danger`), one column of cards. One primary action
per card; destructive actions sit in their own card, never beside a save button.

### Sign-in

A closed surface, intentionally not built from the product tokens: black panel with the yellow
K and the slogan, a light panel with one yellow action. It is reproduced from the approved
original in [`mocks/login.html`](mocks/login.html). Do not restyle it to match the product; the
contrast between the two is deliberate.

## Components

Every component is demonstrated with its states in [`mocks/components.html`](mocks/components.html).

| Component           | Height / inset                 | Rules                                                                                                                    |
| ------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `.btn`              | 40px, 16px padding             | Square. `--primary` is blue; one per view. `--sm` is 32px, for table cells and pane actions. `aria-pressed` for toggles. |
| `.input`, `.select` | 40px, 12px padding, 4px radius | Visible label above, hint below. Never a placeholder as label.                                                           |
| `.check-row`        | 28px row                       | 18px box, label to the right, whole row clickable.                                                                       |
| `.seg`              | 38px                           | Two to four options, current filled with `--brand-wash`.                                                                 |
| `.tab` / `.subtab`  | 48px / 44px                    | Current is ink text with a 2px underline; on the black masthead the underline may be yellow.                             |
| `.view-switch`      | 32px                           | Page vs Console. Lives in the page bar, never in the masthead.                                                           |
| `.rail-link`        | 40px (console 30px)            | Icon, label, count right. Current: wash + 2px left rule.                                                                 |
| `.list__row`        | 56px+                          | State, title, one meta line, trailing count.                                                                             |
| `.crow`             | 36px                           | State, number, title, labels, author · age. The console's dense row.                                                     |
| `.table`            | 48px rows                      | 13px caps head on `--surface-2`; numbers right-aligned and tabular.                                                      |
| `.card`             | 56px head, 16px body           | A boundary, not a decoration. No radius, no shadow.                                                                      |
| Pills and labels    | 24px                           | A pill is a word. A label carries its own colour dot or tint.                                                            |
| `.avatar`           | 24 / 32 / 56 / 220             | Square, generated superformula. Never a letter bubble.                                                                   |
| `.notice`           | 16px inset                     | Fact plus consequence; `--brand` for a hint, default for a warning.                                                      |
| `.empty`            | 48px inset                     | Says what is empty, then what to do.                                                                                     |
| `.timeline`         | 32px avatar column             | Header strip, body; the rule is implied by the avatar column.                                                            |
| `.diff` / `.code`   | 13px mono, 48px gutters        | Add/delete rows tinted; changed hunk marked in the code pane.                                                            |
| `.palette`          | 690px, 11vh from top           | One overlay, server-rendered, local filter.                                                                              |
| `.console-foot`     | 26px                           | Reports state; moves nothing.                                                                                            |

### Open: what a destructive row action says and looks like

The framework has no danger button, and colour is for state. Four row actions in the product
destroy access, a ref, a label or a rule, and they currently draw as ordinary buttons. Three
ways to close that — a red button, deletion moved to the record's own card, or a quiet
`Remove bjorn…` that leads to a confirmation naming the object and stating the consequence in
red text — are drawn side by side in [`mocks/danger.html`](mocks/danger.html). Nothing there is
contract until the decision is taken; the rule then moves into `framework.css` and
`components.html` first, and the product follows.

## Interaction and keyboard

- **Selection:** one selected record, always visible. Clicking a row selects it; it never
  navigates. Opening the full record is an explicit action (`↵`, or a button).
- **Palette:** `Ctrl/⌘ K` or `/`; arrows move, `Enter` opens, `Esc` closes.
- **Lists:** `↑`/`↓` move the selection, `Home`/`End` jump, `Enter` opens the full page.
- **Focus:** 2px `--brand` ring, 2px offset, never removed. The skip link is the first tab stop.
- **Theme:** the toggle is a `/settings/theme` form; without JavaScript it reloads in the other
  theme, with it the page flips instantly.

## Accessibility

- Text contrast ≥ 4.5:1; control boundaries ≥ 3:1; focus ring ≥ 3:1 against both neighbours.
- Controls 40px tall; dense rows 36px; nothing clickable below 24px in either dimension.
- Status is never colour alone: open/closed carry a word or a glyph with an accessible name.
- Current location uses `aria-current="page"`; the current row of a console uses
  `aria-current="true"`.
- One `<h1>` per page; panes use `<h2>`.
- Panes are labelled regions; the status bar is `role="status"`.
- Empty, loading and error states exist **per pane**, so a failing pane never blanks the page.

## Content

- Write the fact, then the consequence. One sentence each.
- No exclamation marks, no "Oops", no slang in errors.
- A badge is a readable word: `401` is a number, `refused` is an answer.
- Dates are relative ("3 days ago") with the absolute value in `title`/`<time>`.
- Hash lengths: 7 characters in prose, full when copied.

## Do / do not

**Do** use colour for state and identity; give every row a number, a title and one meta line;
let panes own their padding; write the consequence next to the fact; use one primary action.

**Do not** round cards, tables, avatars or buttons; put yellow text on white or use it as an
indicator; explain a 40px control with an 11px label; add a second tab bar for content the
first one already names; hide a setting behind a permission the user cannot see.

## Files

| Path                                                                                          | What                                                                 |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `index.html`                                                                                  | Gallery: every screen, one link each — no images                     |
| `mocks/components.html`                                                                       | Token and component catalogue                                        |
| `mocks/login.html`                                                                            | The approved sign-in, reproduced exactly                             |
| `mocks/repo.html`, `mocks/issues.html`, `mocks/profile.html`, `mocks/settings.html`           | Page layouts                                                         |
| `mocks/console-issues.html`, `console-pull.html`, `console-code.html`, `console-palette.html` | The console view                                                     |
| `mocks/avatars/`                                                                              | The avatar system, its five families, sizes, and one hundred handles |
| `framework.css`                                                                               | The reference implementation; the product uses the same class names  |
| `framework.js`                                                                                | Header from a context description, avatars, theme, icon set          |
| `STATUS.md`                                                                                   | What is implemented in the product, and what is next                 |

Mocks are deliberately vanilla: no framework, no build, no dependencies. A mock that needs a
toolchain cannot be trusted to describe a page the server renders.

## Naming

The class names in `framework.css` are the product's class names — `.console`, `.console-rail`,
`.crow`, `.rail-link`, `.side-section`, `.palette` — so a component cannot be "almost right" in
one place and right in another. Page-level helpers (`.spec*`, `.gallery*`) exist only inside
these documentation pages.
