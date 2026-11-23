# Visual QA

The half of the audit that needs eyes. `STATUS.md` records the structural pass — every page
against its mock, class by class, and the narrow-width rules that reasoning can settle. This
is the other half: one sitting, both themes, every surface, with the exact address to open
and the thing that would be wrong.

Run the app (`bun run dev`, or the compose stack) and open `http://github.localhost`. Sign in
as a member of a group with a repository in it. Use the theme switch in the masthead to do
the second pass in **dusk**; do not judge dark mode from a screenshot.

A mismatch is a product bug unless it needs a component the framework does not have. In that
case the component lands in `docs/contributor/design/` first, with a mock, and the page
follows. Do not fix a page by adding a style to `app.css`.

## What to look at, and what would be wrong

| #   | Address                                      | Look at                                                                                        | Wrong if                                                                                                              |
| --- | -------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | `/`                                          | Masthead (two rows, black, yellow K), page head, one card of repository rows                   | The masthead is not black in either theme; the card has a radius or a shadow; a row is taller than 56px               |
| 2   | `/acme/widgets` (a repository)               | Page head, branch picker row, the checks chip, commit card, tree rows, README card, facts rail | The checks chip is green when nothing ran; the rail shows Languages or a per-row last commit; the fork button appears |
| 3   | the same, scrolled                           | Facts rail at the right, `About`/`Releases`/`Contributors`                                     | The rail floats on the paper; a block is a card inside a card                                                         |
| 4   | `/{owner}/{repo}/issues`                     | Rail state/labels/reporter, 36px rows, the record pane: thread, reply, facts                   | Rows are 40px+; the reply is not in the pane; a pane failure blanks the others                                        |
| 5   | `?selected=<n>` on that address              | The `Linked` fact: `#n` in mono, the target's title in muted                                   | A reference to another repository is a link with a title this repository never read; the record lists itself          |
| 6   | `/{owner}/{repo}/pulls`                      | Same frame, wider record pane, checks list, merge gate                                         | The gate sentence is not green/red by state; the pane is a page again                                                 |
| 7   | `/{owner}/{repo}/blob/main/<file>`           | Code pane, gutter, line numbers, file icon colour                                              | Line numbers vanish on the add/delete washes; a file icon is recoloured by the page                                   |
| 8   | `/{owner}/{repo}/tree/main` then a directory | The rail tree, `.crow--file` rows, New file/Upload only with write access                      | The tree repeats the masthead's repository name; Upload appears without a push permission                             |
| 9   | `/{owner}/{repo}/commits/main`               | Dense commit rows, ref rail                                                                    | Commit rows wrap; the sha is not mono                                                                                 |
| 10  | `/{owner}/{repo}/commit/<sha>`               | Changed-file list in the rail, diff in the middle, `+n`/`−n` colours                           | The diff header counts are not state colours; the gutter is missing                                                   |
| 11  | `/{owner}/{repo}/blame/main/<file>`          | Blame column, code, author grouping                                                            | The blame column jitters between lines                                                                                |
| 12  | `/{owner}/{repo}/edit/main/<file>`           | File name and message fields, editor                                                           | The editor is a bare textarea without the toolbar                                                                     |
| 13  | `/{owner}/{repo}/new/main` (upload)          | The dashed zone, the file list, the red over-limit warning                                     | The zone is not a label for the picker; the list is a table                                                           |
| 14  | `Ctrl/⌘ K` on any page                       | Palette: places, the page's own records, actions; filter hides an emptied group                | A group stays visible with no items; the overlay is a page                                                            |
| 15  | `/users/{login}`                             | Person column, open pulls and issues cards, repositories                                       | The cards show repositories only; a "Sponsor" or "Pinned" block appears                                               |
| 16  | `/settings/profile`                          | Grouped rail (Account/Access/Danger), fields, one primary per card                             | The rail is one flat list; a save button is yellow twice on one screen                                                |
| 17  | `/settings/tokens`                           | Active tokens table, revoke row action                                                         | Revoke is a solid red button in the row                                                                               |
| 18  | `/settings/delete`                           | The confirmation card, typed name, red button                                                  | Cancel is not the quiet option                                                                                        |
| 19  | `/settings/security`                         | Passkeys, the Add button, other methods                                                        | A passkey row's remove is red                                                                                         |
| 20  | `/admin`                                     | Stats strip, tables, cards                                                                     | A table row is taller than 48px; numbers are not tabular                                                              |
| 21  | `/admin/audit`                               | The audit table and its filters                                                                | Long detail wraps inside a cell and breaks the table                                                                  |
| 22  | `/docs`                                      | Docs rail, article measure, table skin                                                         | The prose measure runs the full 1360px                                                                                |
| 23  | `/notifications`                             | Cards of rows, unread marks                                                                    | The unread mark is a grey dot                                                                                         |
| 24  | A destructive action anywhere                | Quiet named row action, then the red confirmation                                              | Red fills a row, or the action happens without a confirmation                                                         |

## Narrow widths

Resize the window and walk 1, 4, 6, 7, 14, 16 and 17 at **1280, 1180, 900, 720 and 375**.
The rules are in `framework.css` and are reasoned about in `STATUS.md`; check them:

- **1280** — everything shows. The record pane's facts are not narrowed by the rail.
- **1180** — a desk's facts rail collapses; a console's record pane collapses, and on the
  issues/pulls consoles the _rail_ steps aside so the list and the record still share.
- **900** — a desk is one column. A filter desk's rail (settings, docs) becomes the
  **Filters/Contents** disclosure; opening it shows the groups as a horizontal strip, and
  the first record is not pushed a screen down. A console with a selected record shows the
  record and a **Back to …** link.
- **720** — the masthead keeps the K, truncates the scope pill and folds search into the
  palette; console rows keep their labels out of the list.
- **375** — a table in a card scrolls inside the card instead of being clipped. Nothing is
  reachable only by guessing: every pane that hides has a control that opens it.
- **320** — the same as 375 with less room: the bar's action row wraps rather than clips.

### The four things the first pass got wrong, at 375 and 320

These were measured at 375×800 and are worth re-measuring; a regression here is the bug.

1. **The issues console bar** (`/{owner}/{repo}/issues`) must be two rows, not three, and
   every action must be on screen: `Labels`, `Milestones`, `New issue`. The repository name
   must not be in the bar (the masthead's scope and the heading already say it). Wrong if a
   button is clipped at the bar's right edge, if the bar is 48px tall with its cluster
   spilling out, or if the cluster overlaps the bar's bottom rule. At 320 the cluster may
   wrap inside the bar; a wrapped button is fine, a clipped one is not.
2. **A row's title** on that console — and on `/{owner}/{repo}/pulls` — must read as a
   title, not ten characters. The author and age are gone from the row (the pane it opens
   names them); the comment count and a `Draft` marker stay. Wrong if `Blame is…` truncates
   at 375, if the comment count disappears, or if `Draft` disappears with the byline.
3. **The status bar** must show `#41 selected of 24` and `Load more` without a horizontal
   scroll or a clipped link. `Showing 10 of 24 open issues` and the repository name are
   hidden here; the heading says both. Wrong if `Load more` is cut off, if the bar scrolls
   sideways, or if the footer shows a separator with nothing between them.
4. **The masthead's scope pill** must read `enroute-041`, truncated with an ellipsis if it
   must be, and never `/ enroute-041` or `enroute-04` with the owner gone and a slash left
   behind. The palette button is hidden at 375 (a touch layout has no keyboard door); the
   theme switch and the account avatar stay. Wrong if the pill collapses to an icon and a
   slash, if the leaf is clipped mid-word without an ellipsis, or if the masthead overflows
   the viewport.

At 320, repeat 1–4: the bar is allowed to grow a third row, the scope pill narrower, the
title shorter. Nothing may be clipped or scrolled off the page.

Wrong at any width: a horizontal scrollbar on the page itself; a nav item that is not on
screen and cannot be reached; a rail that overlaps the content; a table column that is
clipped with no scroll.

## When something is wrong

Note the address, the theme and the width. If the mock disagrees with the product, the mock
is the contract and one of the two is a bug — `STATUS.md` says which one was corrected and
why. Add the page to the audit table there.
