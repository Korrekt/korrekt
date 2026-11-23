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

## When something is wrong

Note the address, the theme and the width, and what you saw. If the mock disagrees with the
product, the mock is the contract and one of the two is a bug — `STATUS.md` says which side
was corrected and why. Add the page to the audit table there.
