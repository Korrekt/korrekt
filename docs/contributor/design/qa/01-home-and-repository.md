# 1 — Home and a repository

**Time:** about five minutes. **Routes:** `/`, then one repository of yours (for example
`/acme/widgets`).

Open the app, sign in as a member of a group with a repository. Do the list below in light,
then switch the masthead theme and re-check the colour rows in dusk.

- [ ] **`/` — the masthead.** Two rows, black in both themes, the yellow K at the start.
      Wrong if: the masthead takes the page's surface instead of black.
- [ ] **`/` — the repository rows.** One card; each row is one line — name, visibility pill,
      the description where there is width for it, the age at the right.
      Wrong if: the card has a radius or a shadow; a row is taller than 56px; a description
      wraps onto a second line or shoves the age out of the row.
- [ ] **The repository page — head.** Name and owner, visibility pill, Watch/Star/Clone,
      then the branch picker, the branch and tag counts, and the checks chip.
      Wrong if: the checks chip is green when nothing ran; a Fork button appears; the pill
      says only Public or Private instead of naming one of the four rungs, or it is grey.
- [ ] **The repository page — body.** Commit card, tree rows, README card, and the facts
      rail at the right: About, Releases, Contributors.
      Wrong if: a tree row prints a last-commit message or an age; the rail shows Languages;
      a block is a card inside a card; the latest release is repeated as a pill in the head.
- [ ] **Scrolled down.** The facts rail stays a rail, not a floating card; the README keeps
      its measure rather than running the full width.

**Done when** the three addresses above look right in both themes.

**Stop here.** The next card is a different sitting: [2 — Issues and pulls](02-issues-and-pulls.md).
