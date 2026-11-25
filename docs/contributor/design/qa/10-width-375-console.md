# 10 — The console at 375

**Time:** about five minutes. **Route:** `/{owner}/{repo}/issues` (list, no selection), then
one pull request, at **375×800**. Pulls follow the same rules.

These four were regressions once; each is worth re-measuring.

- [ ] **The bar.** Two rows, and every action is on screen: Labels, Milestones, New issue.
      The repository name is absent (the masthead's scope and the heading say it).
      Wrong if: a button is clipped at the right edge, or the cluster spills out of a 48px bar.
- [ ] **A row's title.** It reads as a title, not ten characters. The author and age are
      gone from the row; the comment count and a `Draft` marker stay.
      Wrong if: `Blame is…` truncates, the comment count disappears, or `Draft` goes with the
      byline.
- [ ] **The footer.** It shows `#20 selected` and `Load more`, with no sideways scroll and
      no clipped link. `Showing 10 of 24 open issues` and the repository name are hidden.
      Wrong if: `Load more` is cut off, the bar scrolls sideways, the record's segment carries
      a count, or a separator stands with nothing between them.
- [ ] **The masthead's scope pill.** It reads `enroute-041`, ellipsized if it must be, and
      never `/ enroute-041` or `enroute-04` with the owner gone and a slash left behind. The
      palette button is hidden; the theme switch and the account avatar stay.
      Wrong if: the pill collapses to an icon and a slash, or the masthead overflows.
- [ ] **With filters open.** The strip sits under the bar, above the list and covers neither the list nor
      the footer; every group is reachable by scrolling sideways only.
- [ ] **The whole page.** No horizontal scrollbar on the document.

**At 320**, repeat the first four: the bar may grow a third row, the scope pill narrower,
the title shorter. Nothing may be clipped or scrolled off the page.

**Done when** all six hold at 375, and the first four still hold at 320.

**Stop here.** Next sitting: [11 — Facts, tables and rails](11-width-facts-tables-rails.md).
