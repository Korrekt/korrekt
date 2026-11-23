# Korrekt design framework

The visual contract for the product, and the reference implementation of it. One stylesheet,
one interface icon library plus a file-type set, one small behaviour script, plain HTML
mocks, no build step.

- **View it:** open [`index.html`](index.html) in a browser, then
  [`mocks/components.html`](mocks/components.html) and [`mocks/icons.html`](mocks/icons.html).
- **Status of the framework:** complete for the surfaces the product has today.
- **Status of the product:** implemented, audit closed — see [`STATUS.md`](STATUS.md). The
  framework is the source of truth; where the app differs, the app is wrong. The half that
  needs eyes is the checklist in [`QA.md`](QA.md).

---

## Decisions this framework locks

| Question              | Answer                                                                                                                                                                                          | Why                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ground                | White `#FFFFFF`; dark `#0B0E12`                                                                                                                                                                 | Pure black gives the black masthead nothing to be darker than.                                                                                                                                                                                                                                                                                  |
| Corners               | Square everywhere except fields and the menu panel (4px), and badges (pill)                                                                                                                     | Rounded cards read as a generic component kit, not a forge; a floating menu is a field over the page.                                                                                                                                                                                                                                           |
| Header                | Black in both themes, two rows, 64px + 48px                                                                                                                                                     | The sign-in's black panel, carried inside.                                                                                                                                                                                                                                                                                                      |
| Primary colour        | Strong yellow `#FFE629` — the K, the current section, the one primary action in a view                                                                                                          | The sign-in's one accent, carried at full strength. The primary button is yellow with ink text.                                                                                                                                                                                                                                                 |
| Link/focus colour     | Strong blue `#0B4DFF` on white, `#3D7DFF` on dark                                                                                                                                               | Yellow cannot be link text on white (1.26:1); links and focus need their own strong hue.                                                                                                                                                                                                                                                        |
| State colours         | Strong green open/healthy, strong purple closed, strong magenta merged, strong red failure, orange warning                                                                                      | State is never decoration, and never a grey tint: the hue is saturated enough to read at a glance.                                                                                                                                                                                                                                              |
| Scoped labels         | `Risk::High` draws as one chip in two parts — the scope on a deeper shade of the label's hue, the value on the hue — and the rail groups the values under their scope, everything in name order | A flat `Risk::High` at 13.5px reads as one long word, and two chips would say the halves are unrelated. Nothing about the name changes: the store, the filter and the API keep the `::`.                                                                                                                                                        |
| Destructive action    | Quiet, named row action; solid red confirmation                                                                                                                                                 | Red belongs where the consequence is stated, not on every row. See [`mocks/danger.html`](mocks/danger.html).                                                                                                                                                                                                                                    |
| Icons                 | Lucide for the interface (24px grid, 2px stroke); Material Icon Theme for file and folder types, in colour                                                                                      | One grid and one stroke stop the interface growing a second set of silhouettes. A file type is a different job: its own mark and colour say what it is at 16px. ISC and MIT licensed.                                                                                                                                                           |
| Avatars               | One superformula generator, five parameter families chosen by the seed, one or two background carves                                                                                            | One envelope gave one silhouette; five give a field range. Each family is gated against both discs and spider legs. No core, no ring: the carve is the composition. The palette is maximum-saturation; the silhouette, not a muted tint, carries identity.                                                                                      |
| Console view          | The only rendering for issues, pull requests and files; no page view or switch, and no second page for one record                                                                               | One view keeps the filters, the selection and both state counts together, and a route cannot drift from its reference. `/{owner}/{repo}/issues/:n` and `/pull/:n` redirect to the console's selection, so an old link and the menu land on the same markup.                                                                                     |
| Record in the console | The selected record is read and answered in the console's own pane: its conversation, a reply, its facts — `console--thread`                                                                    | Opening the record's page must not be the only way to read or answer it. The list and the pane split the width evenly; the row keeps its title and byline, and the labels live in the pane.                                                                                                                                                     |
| Cross-references      | `Linked` is recorded when a body or comment is written (`#42`, `owner/repo#42`), never derived by reading every body                                                                            | A link drawn from a scan grows with the repository and runs on every page view. Recording it costs one row on a write already happening; another repository's record is named, not described, because this one never read it. See [`../decisions/0071-linked-is-recorded-not-scanned.md`](../decisions/0071-linked-is-recorded-not-scanned.md). |
| Narrow console        | One column: the list, or the record you opened, with a back link                                                                                                                                | At a phone's width a list beside a pane leaves both unreadable. The record's own page is a redirect into this view, so without the back link a tap would strand the reader. `console--reading` is set only when the address names a record; `/issues` still starts on the list.                                                                 |
| Density               | Dense rows, always: 36px console rows, and the page's own heights — no comfortable mode                                                                                                         | A second row height is a second set of heights to keep aligned, and the console exists to scan. The product dropped the switch, so the framework draws no alternative.                                                                                                                                                                          |
| Typeface              | System UI stack, no webfont                                                                                                                                                                     | Bundle weight buys nothing on a self-hosted forge.                                                                                                                                                                                                                                                                                              |

## Principles

1. **Colour means something, and it is strong.** Ink for structure, blue for links and
   focus, yellow for the primary action and identity, saturated hues for state. If a colour
   is decorative, remove it; if it is grey, it is probably not a state.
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
| `--paper`       | `#FFFFFF` | `#0B0E12` | Page ground                         |
| `--surface`     | `#FFFFFF` | `#121821` | Cards, panes                        |
| `--surface-2`   | `#F2F4F7` | `#1A212B` | Heads, rails, status bar            |
| `--ink`         | `#0B0F14` | `#F7F9FC` | Titles, rules                       |
| `--muted`       | `#475467` | `#AAB6C4` | Secondary copy                      |
| `--line`        | `#E4E7EC` | `#2C3644` | Rules                               |
| `--line-strong` | `#7D8795` | `#66788C` | Control borders                     |
| `--brand`       | `#0B4DFF` | `#3D7DFF` | Links and focus                     |
| `--primary`     | `#FFE629` | `#FFE629` | The one primary action              |
| `--mark`        | `#FFE629` | `#FFE629` | The K, current section, one primary |
| `--open`        | `#067A3A` | `#00E676` | Open, healthy                       |
| `--shut`        | `#7C3AED` | `#B26BFF` | Closed                              |
| `--merged`      | `#A21CAF` | `#E879F9` | Landed                              |
| `--warn`        | `#B93A0A` | `#FF9D00` | Attention                           |
| `--fail`        | `#C4001C` | `#FF3B4E` | Refused, broken                     |
| `--danger`      | `#C81E1E` | `#C81E1E` | A destructive action                |

The primary button is `--primary` with `--primary-ink` text and no border; do not use
`--primary` as text on white. Contrast is specified and measured in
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
- Radius: `0` by default. `4px` on inputs, selects and the menu panel (a floating field).
  `999px` on pills and dots. Nothing else.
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

Facts collapse first where a desk still has a third column (1180px), then rails (900px), and
the content keeps its measure. A desk that is already one column has somewhere for the facts
to go, so they follow the content instead of disappearing: `desk--two` at 1180px, every desk
at 900px. On a filter desk the rail becomes a no-JavaScript **Filters** toggle; opened, the
groups are one horizontal strip above the records, so the first record is not pushed a
screen down.

### Console

The console is the only rendering for issues, pull requests and files. There is no
Page view and no Page/Console switch to keep in step.

- Grid: 244px rail, fluid records, 380px record; 26px status bar across the bottom.
- Rail 30px rows; records 36px rows; record pane sections headed at 36px.
- Selection is `?selected=<id>`. The list stays; the URL is the state.
- The record pane collapses at 1180px and the rail at 860px; the list is always the list.
  On the issues and pulls consoles (`console--thread`) the rail is what steps aside at
  1180px, behind the bar's no-JavaScript **Filters** disclosure (the desk's checkbox and
  label): opened, the groups are wrapped rows of links in a capped strip above the list,
  and the record pane keeps its column. The bar wraps by its own rule, not a viewport media
  query, so a narrow column gets two rows while a wide one stays one line. At 900px the
  list and the record take turns: a selected record is the page, with a **Back to …** link.
  Below 640px the bar keeps its phone rules (its
  copy of the repository goes first), a row keeps its state, number, title, comment count
  and draft marker while its author and age (`.crow-byline`) move to the pane it opens, and
  the status bar drops the slice and the repository so `Load more` stays on it. Below 480px
  the masthead's scope keeps the leaf and drops the owner and its slash.
- The bar carries the current state's count beside the title (`Issues 11`, `Pull requests 12`).
- The tabs show both counts; both states are read once so rail and tabs agree.
- The status bar reports selection, the shown slice (`Showing 10 of 12 open issues`) and a
  `Load more` link at its right end when more rows exist. It never decorates.
- Used on issues, pull requests and files. Any page with a stable list can adopt it.

### Profile

The person is a 300px column (avatar, name, bio, facts), their work is the remaining two
thirds (open pulls and issues, repositories they own). The column is sticky above 860px.
There is no pinned set and no contribution graph: a pin is a preference nothing stores yet,
and a contribution graph is an aggregate over every actor's history rather than state this
forge keeps.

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

| Component                     | Height / inset                 | Rules                                                                                                                                                                                                                                                                                                                             |
| ----------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.btn`                        | 40px, 16px padding             | Square. `--primary` is strong yellow with ink text and no border; one per view. `--sm` is 32px, for table cells and pane actions. `--danger` is solid red for a confirmed destructive action. `aria-pressed` for toggles.                                                                                                         |
| `.btn--link`                  | 14px text                      | A `<button>` for a POST that must not be a link. It drops the 40px control shape and takes the link colour; hover underlines, never fills.                                                                                                                                                                                        |
| `.skip-link`                  | off-screen at rest             | The shell's first tab stop. One header-height above the viewport until `:focus`, which brings it to the top left. Never `display: none`.                                                                                                                                                                                          |
| `.theme-switch`               | 40px header control            | The glyph names the destination: `.theme-moon` in light, `.theme-sun` in dusk. The accessible name names the theme it switches to.                                                                                                                                                                                                |
| `.input`, `.select`           | 40px, 12px padding, 4px radius | Visible label above, hint below. Never a placeholder as label.                                                                                                                                                                                                                                                                    |
| `.check-row`                  | 28px row                       | 18px box, label to the right, whole row clickable.                                                                                                                                                                                                                                                                                |
| `.md-editor`                  | 38px bar, 170px+ body          | Toolbar, Write/Preview tabs, and a plain Markdown textarea. Preview is server-rendered with the same renderer as the stored comment.                                                                                                                                                                                              |
| `.upload`                     | 2px dashed zone, 44px rows     | The zone is a `label for` the native input, so it opens the picker without script. Dragging and the per-file list are enhancement; over the limit turns zone and warning a saturated red.                                                                                                                                         |
| `.seg`                        | 40px                           | Two to four options on a 2px surface track; current is a strong yellow fill with ink text.                                                                                                                                                                                                                                        |
| `.tab` / `.subtab`            | 48px / 44px                    | Current is ink text with a 2px underline; on the black masthead the underline is yellow.                                                                                                                                                                                                                                          |
| `.rail-link`                  | 40px (console 30px)            | Icon, label, count right. Current: strong yellow fill, 3px ink left rule.                                                                                                                                                                                                                                                         |
| `.rail__item`                 | 40px                           | Sidebar group link. Current: strong yellow fill, 3px ink left rule, 12px text inset.                                                                                                                                                                                                                                              |
| `.list__row`                  | 49px, one line                 | State, title, one meta line, trailing count. `.list--repos` puts the description on the title's own line, ellipsised after the name, so a repository row is the same height with or without one.                                                                                                                                  |
| `.crow`                       | 36px                           | State, number, title, labels, author · age. The console's dense row.                                                                                                                                                                                                                                                              |
| `.table`                      | 48px rows                      | 13px caps head on `--surface-2`; numbers right-aligned and tabular.                                                                                                                                                                                                                                                               |
| `.table-scroll`               | no appearance                  | The wrapper a board table needs when it cannot fit: the table scrolls itself instead of pushing the page sideways. No visual of its own, so it is shown inside the boards in `console-*.html`, not in the catalogue.                                                                                                              |
| `.form-page`                  | 44rem card                     | A page that is one form reads at a column, not across the window. Shown by `mocks/console-upload.html`.                                                                                                                                                                                                                           |
| `.card`                       | 56px head, 16px body           | A boundary, not a decoration. No radius, no shadow.                                                                                                                                                                                                                                                                               |
| Pills and labels              | 24px                           | A pill is a word. A label is a solid chip of its own hue, with the ink (black or white) that reads on it. A scoped label (`Risk::High`) is that chip in two parts: the scope on the hue at 18% black, the value on the hue.                                                                                                       |
| `.pill--public` … `--private` | 24px                           | The visibility ladder (0073), one hue per rung: green public, blue internal, purple organisation, orange private. An icon repeats the rung so the word is not the only carrier. The four are drawn together in `mocks/components.html`.                                                                                           |
| `.avatar`                     | 24 / 32 / 56 / 220             | Square, generated superformula. Never a letter bubble.                                                                                                                                                                                                                                                                            |
| `.person`                     | inline                         | An avatar beside a name at a 4px gap. `img` is `display: block` framework-wide, so this wrapper is what keeps the two in one line.                                                                                                                                                                                                |
| `.icon`                       | 18 / 20 / 24                   | Lucide, 24px grid, 2px stroke, `currentColor`. Named from [`icons.js`](icons.js); never drawn inline.                                                                                                                                                                                                                             |
| `.file-glyph`                 | 15 / 16 / 19 / 24              | Material Icon Theme, coloured by the theme. Named from [`file-icons.js`](file-icons.js); the page sizes it and never recolours it.                                                                                                                                                                                                |
| File icons                    | 19px                           | `file-glyph` + `file-tone--<kind>`: extension-specific shape (file-code, file-text, file) and a strong colour; folders keep the brand blue.                                                                                                                                                                                       |
| `.notice`                     | 16px inset                     | Fact plus consequence; a 3px state rule. `--brand` hint, `--open`, `--warn`, `--fail`.                                                                                                                                                                                                                                            |
| `.confirm`                    | 640px, 24px body               | Names the object, states the consequence in red, one red action, one quiet way back. Never a red row.                                                                                                                                                                                                                             |
| `.empty`                      | 48px inset                     | Says what is empty, then what to do.                                                                                                                                                                                                                                                                                              |
| `.timeline`                   | 32px avatar column             | Header strip, body; the rule is implied by the avatar column.                                                                                                                                                                                                                                                                     |
| `.diff` / `.code`             | 13px mono, 48px gutters        | Add/delete rows tinted; changed hunk marked in the code pane.                                                                                                                                                                                                                                                                     |
| `.palette`                    | 690px, 11vh from top           | One overlay, server-rendered, local filter.                                                                                                                                                                                                                                                                                       |
| `.menu`                       | 44px items                     | A `<details>` disclosure: trigger, floating paper panel, one hairline, overlay shadow, 4px field radius. Current row: ink 3px rule.                                                                                                                                                                                               |
| `.console-foot`               | 26px                           | Reports state; moves nothing. Below 720px it scrolls, because `Load more` sits at its end.                                                                                                                                                                                                                                        |
| `.filter-toggle`              | 40px control                   | A hidden rail's no-JavaScript disclosure: the checkbox is the state, the label is the button, and the rail becomes wrapped rows of links in a capped strip while it is open. Drawn by a filter desk below 900px and by a console thread in the bar below 1180px; never above. A rail must never vanish with the navigation on it. |
| `.merge-ready`                | inline                         | The merge gate's sentence in `--open`; `--fail` when a requirement refuses. A state, so a state colour — never a grey tint, never a green button.                                                                                                                                                                                 |
| `.diff-add`, `.diff-del`      | inline                         | The added/deleted counts in a changed-file header, in the diff's own colours.                                                                                                                                                                                                                                                     |

### Destructive actions: quiet row, red confirmation

The framework has one destructive button, `.btn--danger`: solid red, for the confirmation
step only. A destructive row action is a quiet button that names its object and ends in an
ellipsis (`Remove bjorn…`); it opens a confirmation that names the object, states the
consequence in red, and offers the red button. Cancel is quiet, so the safe action is the
easiest one. Red never fills a row, and the two call sites that only stop work or record a
review verdict do not use the class. The reasoning and the rejected options are in
[`mocks/danger.html`](mocks/danger.html); the surface itself is
[`mocks/confirm.html`](mocks/confirm.html).

## Interaction and keyboard

- **Selection:** one selected record, always visible. Clicking a row selects it; it never
  navigates. Opening the full record is an explicit action (`↵`, or a button).
- **Palette:** `Ctrl/⌘ K` or `/`; arrows move, `Enter` opens, `Esc` closes.
- **Menus:** the summary is the button; `Esc` or a click outside closes, and `Esc` returns
  focus to the trigger.
- **Lists:** `↑`/`↓` move the selection, `Home`/`End` jump, `Enter` opens the full page.
- **Focus:** 2px `--focus` ring, 2px offset, never removed; blue on paper and yellow on the
  black masthead. The skip link is the first tab stop: off-screen at rest, on focus it lands at
  the top left over the header, and `:target` keeps the sticky header off whatever it jumps to.
- **Theme:** the toggle is a `/settings/theme` form; without JavaScript it reloads in the other
  theme, with it the page flips instantly. One glyph is drawn — the moon in light, the sun in
  dusk — and the accessible name says which theme it switches to.
- **Disclosures:** a hidden rail is a checkbox plus a label (`Filters`, `Contents`). Tab
  reaches the checkbox, Space toggles it, and the focus ring is drawn on the visible label,
  which names the checkbox with `for`. The label reads `Hide filters`/`Hide contents` while
  the rail is open and is the same control that closes it.

## Accessibility

- Text contrast ≥ 4.5:1; control boundaries ≥ 3:1; focus ring ≥ 3:1 against both neighbours.
- Controls 40px tall; dense rows 36px; nothing clickable below 24px in either dimension.
- Status is never colour alone: open/closed carry a word or a glyph with an accessible name.
- Current location uses `aria-current="page"`; a segmented switch accepts `"page"` or
  `"true"`; the current row of a console uses `aria-current="true"`.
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

**Do** use strong colour for state and identity; give every row a number, a title and one meta
line; let panes own their padding; write the consequence next to the fact; use one primary
action; name an icon from the library instead of drawing one.

**Do not** round cards, tables, avatars or buttons; put yellow text on white or use it as an
indicator; explain a 40px control with an 11px label; add a second tab bar for content the
first one already names; hide a setting behind a permission the user cannot see; use a red
button in a row or a grey tint for a state.

## Files

| Path                                                                                                                                                                                                                                                       | What                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `index.html`                                                                                                                                                                                                                                               | Gallery: every screen, one link each — no images                                |
| `mocks/components.html`                                                                                                                                                                                                                                    | Token and component catalogue, including the shell chrome                       |
| `mocks/menu.html`                                                                                                                                                                                                                                          | The menu: closed and open, in the header and on paper, and its item states      |
| `mocks/icons.html`                                                                                                                                                                                                                                         | The icon library, its groups, aliases and live filter                           |
| `mocks/login.html`                                                                                                                                                                                                                                         | The approved sign-in, reproduced exactly                                        |
| `mocks/repo.html`, `mocks/profile.html`, `mocks/settings.html`                                                                                                                                                                                             | Page layouts                                                                    |
| `mocks/console-issues.html`, `console-pulls.html`, `console-pull.html`, `console-files.html`, `console-code.html`, `console-blame.html`, `console-commits.html`, `console-commit.html`, `console-edit.html`, `console-upload.html`, `console-palette.html` | The console view                                                                |
| `mocks/danger.html`                                                                                                                                                                                                                                        | The destructive-action rule, the rejected options and the audit                 |
| `mocks/confirm.html`                                                                                                                                                                                                                                       | The confirmation surface: consequence, red action, quiet way back               |
| `mocks/switch.html`                                                                                                                                                                                                                                        | The open/closed switch treatments, at actual size                               |
| `mocks/avatars/`                                                                                                                                                                                                                                           | The avatar system, its five families, sizes, and one hundred handles            |
| `framework.css`                                                                                                                                                                                                                                            | The reference implementation; the product uses the same class names             |
| `icons.js`                                                                                                                                                                                                                                                 | Lucide v0.468.0 on the 24px grid, plus the product's aliases                    |
| `file-icons.js`                                                                                                                                                                                                                                            | Material Icon Theme file and folder marks, generated by `scripts/file-icons.ts` |
| `MATERIAL-ICON-THEME-LICENSE.txt`                                                                                                                                                                                                                          | The MIT notice that must ship with `file-icons.js`                              |
| `LUCIDE-LICENSE.txt`                                                                                                                                                                                                                                       | The ISC licence and copyright notice that must ship with `icons.js`             |
| `framework.js`                                                                                                                                                                                                                                             | Header from a context description, avatars, theme, menu closing                 |
| `STATUS.md`                                                                                                                                                                                                                                                | What is implemented in the product, the page-by-page audit, and what is next    |
| `QA.md` and `qa/`                                                                                                                                                                                                                                          | The human pass, as cards of one sitting each: the index and its checks          |

Mocks are deliberately vanilla: no framework, no build, no dependencies. A mock that needs a
toolchain cannot be trusted to describe a page the server renders.

A mock is also a contract the product must be able to keep: every element it draws is
something the server can answer. An element that needs data the substrate cannot produce
belongs in neither the mock nor the product. [`STATUS.md`](STATUS.md) records which elements
were removed for that reason, and the read that would have been needed.

## Naming

The class names in `framework.css` are the product's class names — `.console`, `.console-rail`,
`.crow`, `.rail-link`, `.side-section`, `.palette` — so a component cannot be "almost right" in
one place and right in another. Page-level helpers (`.spec*`, `.gallery*`) exist only inside
these documentation pages.
