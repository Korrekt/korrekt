# Visual QA

`STATUS.md` is the structural pass: every page against its mock, class by class, plus the
narrow-width rules reasoning can settle. This is the other half — what only eyes can judge —
split into cards so that no card is more than one short sitting. Do **one card per sitting**.

## Run one card

1. Start the app (`docker compose up -d`) and open `http://github.localhost`. Sign in as a
   member of a group that owns a repository.
2. Pick **one** card below and open the addresses it names.
3. Do the list in light, then switch the masthead theme and re-check the colour rows in
   **dusk**. Do not judge dark mode from a screenshot.
4. Stop at the card's **Done when** line. The next card is a different sitting.

If you only ever do one: **card 2** catches the most.

A mismatch is a product bug unless it needs a component the framework does not have. In
that case the component lands in `docs/contributor/design/` first, with a mock, and the page
follows. Do not fix a page by adding a style to `app.css`.

These cards do not re-check class names or markup — the audit in `STATUS.md` does that.
They check colour, contrast, spacing rhythm, hover and focus, sticky behaviour, and real
content (long names, many labels).

## The pass that produced these cards

Walked on 2026-11-23, `3e1c3d4` to `cb65fee`, on the demo instance at 1280 wide unless a
card names another width. Nine cards produced a product fix; two produced only a correction
to the card itself. The fixes are in that range, so a re-run checks the fixes rather than
the original.

| Card | What the walk found                                                                                                                                                                             |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Watch printed the star count and the two toggles disagreed; a home row's height followed its description (50, 75, 99px in one card); `private` was a boolean where the product needs four rungs |
| 2    | `Files changed` stranded on its own line and read as a heading; the foot placed the record inside a count of the list; rows printed `13 hours ago` where the mock draws `3d`                    |
| 3    | The tree's bar repeated the repository the masthead already names; the foot said `changes commit here`, a note from the mock                                                                    |
| 4    | A `.md` file opened in a bare textarea; upload was already right                                                                                                                                |
| 5    | The profile dated every work card `1970-01-21` — epoch seconds read as milliseconds                                                                                                             |
| 6    | Two yellow `Create token` buttons on one screen; Delete account had no Cancel; `Signed-in browsers` was a quiet link that read as a heading                                                     |
| 7    | Unread wore the green open glyph and read the purple merged one, and marking read rewrote the event's time; admin, audit and docs held                                                          |
| 8    | The repository's Danger zone had no quiet way back beside the red button                                                                                                                        |
| 9    | The card's 423px was wrong: the list is 500 at 1000 — corrected here, not in the product                                                                                                        |
| 10   | The footer no longer carries a count beside the record — corrected here                                                                                                                         |
| 11   | `.field input` beat `.visually-hidden`, so the avatar picker's hidden input widened every page below ~1030 with no visible cause                                                                |

The two design calls have been decided after a QA pass on 2026-11-25. The console's
right-hand rail still repeats the left rail and the tabs: that was reviewed and kept, as
the mock draws it. The filter strip no longer opens above the control that toggles it; it
opens below the bar, and the mock and the product moved together.

## The pages

| Card                                                                | Sitting | What it covers                                           |
| ------------------------------------------------------------------- | ------- | -------------------------------------------------------- |
| [1 — Home and a repository](qa/01-home-and-repository.md)           | ~5 min  | Masthead, repository rows, repository page, facts rail   |
| [2 — Issues and pulls](qa/02-issues-and-pulls.md)                   | ~10 min | Both consoles, the record pane, `Linked`, the merge gate |
| [3 — Code and commits](qa/03-code-and-commits.md)                   | ~10 min | Blob, tree, commits, one commit, blame                   |
| [4 — Writing files](qa/04-writing-files.md)                         | ~5 min  | Edit, upload, the over-limit warning                     |
| [5 — Palette and people](qa/05-palette-and-people.md)               | ~5 min  | The palette's groups, a profile                          |
| [6 — Settings](qa/06-settings.md)                                   | ~8 min  | Profile, tokens, security, delete account                |
| [7 — Admin, docs, notifications](qa/07-admin-docs-notifications.md) | ~8 min  | Admin, audit, docs, notifications                        |
| [8 — A destructive action](qa/08-destructive.md)                    | ~3 min  | The quiet row action and the red confirmation            |

## The widths

Do these after the pages; they are the same console and repository you have already opened.

| Card                                                              | Sitting | What it covers                                   |
| ----------------------------------------------------------------- | ------- | ------------------------------------------------ |
| [9 — The console at 1000](qa/09-width-1000-console.md)            | ~5 min  | The wrapping bar and the filter strip            |
| [10 — The console at 375](qa/10-width-375-console.md)             | ~5 min  | The bar, row titles, footer, scope pill, 320 too |
| [11 — Facts, tables and rails](qa/11-width-facts-tables-rails.md) | ~5 min  | Facts order, disclosures, table scroll           |

## The views

Card 12 is for the four-view switcher in [0097](../decisions/0097-a-view-is-a-projection-of-the-list.md).
It is runnable now: the four views are drawn at `/{owner}/{repo}/issues?view=…`.

| Card                                                    | Sitting | What it covers                                          |
| ------------------------------------------------------- | ------- | ------------------------------------------------------- |
| [12 — Board, backlog, issues and Gantt](qa/12-views.md) | ~10 min | The switcher, the same records in four shapes, the rail |

Card 13 is for the console that spans repositories in
[0112](../decisions/0112-the-console-spans-repositories.md). It is runnable at `/issues`.

| Card                                                                | Sitting | What it covers                                                                   |
| ------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------- |
| [13 — Issues across repositories](qa/13-cross-repository-issues.md) | ~10 min | Rows that name their repository, one filter language, the live pane, `return_to` |

## When something is wrong

Note the address, the theme and the width, and what you saw. If the mock disagrees with the
product, the mock is the contract and one of the two is a bug — `STATUS.md` says which side
was corrected and why. Add the page to the audit table there.
