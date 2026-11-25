# 9 — The console at 1000

**Time:** about five minutes. **Route:** `/{owner}/{repo}/issues?selected=<n>`, window at
**1000×800**. Pulls behave the same.

At 1000 the list and the record share the width and the rail steps aside.

- [ ] **The bar.** Two rows, not three: **Hide filters** on one line beside the heading,
      the heading reads `Issues 24` in full, the repository name is not truncated, and the
      actions (Labels, Milestones, New issue) stay inside the bar.
      Wrong if: the label wraps, the heading truncates to `Issu…`, the repository truncates, or
      an action meets the right edge. The window is 1000 but the column is 500 — the bar must
      wrap by its own width, not by a media query.
- [ ] **Closed.** No rail column and no strip are drawn.
- [ ] **Open it** by clicking the label, or by tabbing to the checkbox and pressing Space.
      The control now reads **Hide filters** and stays where it was; the groups are wrapped
      rows of links in a capped strip under the bar, above the list.
      Wrong if: a group is a tall column showing two of its links; REPORTER is cut at the right
      edge with no sideways scroll that reaches it; a vertical scrollbar appears in the strip;
      scrolling vertically moves the other groups.
- [ ] **While open.** The list and the record stay side by side; the record pane keeps its
      full height and the strip moves only the list; the two columns stay even: 500px each
      at this window.
- [ ] **The page itself.** No horizontal scrollbar on the document.

**Done when** the bar is readable and the strip is usable with one scroll direction.

**Stop here.** Next sitting: [10 — The console at 375](10-width-375-console.md).
