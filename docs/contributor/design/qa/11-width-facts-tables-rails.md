# 11 — Facts, tables and rails

**Time:** about five minutes. **Routes:** a repository overview, `/settings/profile`,
`/docs`, and any page with a table in a card.

Resize to **1180**, **720** and **375** as you go; each check names its width.

- [ ] **Repository facts at 1000 and 720.** About, Releases and Contributors sit below the
      tree and README, full width, in that order. At 1180 a two-column desk (the repository
      overview) is already one column, so its facts follow the content too.
      Wrong if: they are hidden, or they sit above the content.
- [ ] **A desk with a rail at 1180.** A three-column desk may still hide its facts at 1180
      (there is no third column for them), but not below 900.
- [ ] **Settings and docs rails at 900 and below.** Each becomes a **Filters** / **Contents**
      disclosure. Open it: the groups are a horizontal strip, and the first record is not pushed
      a screen down.
      Wrong if: the rail is simply gone, or opening it buries the first record.
- [ ] **A table in a card at 375.** It scrolls inside the card rather than being clipped.
      Wrong if: a column is clipped with no way to scroll to it.
- [ ] **The section nav at 375.** Every item is reachable by scrolling the nav; nothing
      needs a URL typed by hand.

**Wrong at any width:** a horizontal scrollbar on the page itself; a nav item that is not on
screen and cannot be reached; a rail that overlaps the content; a table column clipped with
no scroll.

**Done when** the facts arrive in the right order and no pane is reachable only by guessing.

**That is the last card.** If a card found a mismatch, the reporting rule is in the
[QA index](../QA.md#when-something-is-wrong).
