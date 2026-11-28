# 13 — Issues across repositories

**Time:** about ten minutes. **Route:** `/issues`, then `?selected=owner/name#12` and
`?view=backlog`, `?view=gantt`. Window at 1280 unless a line names another width.

The console over every repository the reader can read (0112). These checks are about what
the page says; the class names are the audit's job.

- [ ] **A row names its repository.** Every row reads `owner/name#12`, and the repository
      of a row is the one that record lives in — not the page's, which has none.
      Wrong if: a row is a bare `#12`; two rows from different repositories read the same;
      the number is truncated when the name is long.

- [ ] **The selection is the row.** Click a row: the address becomes
      `?selected=owner/name%2312` and the pane opens that record. Reload and Back keep the
      selection. The selected row is marked, and only that row.
      Wrong if: `#` ends the query, so the address says `?selected=owner/name`; a row from
      another repository with the same number is marked instead; the pane shows a record
      the row does not name.

- [ ] **The pane is live.** Close, reopen, relabel, assign, set priority and dates, and
      post a comment from the pane. Each write lands on the record and comes back to
      `/issues` with the same selection, not to the repository's console.
      Wrong if: any form posts to `/issues/…`; the write lands but the reader is dropped on
      the record's own page; a write returns to another host.

- [ ] **The filters are one language.** The box and every rail row write `q`: click a
      repository and the address carries `q=repo:owner/name`; click a label and it carries
      `label:…`; "Any state" clears the state clause. The box shows what the rail wrote.
      Wrong if: the rail writes `labels=` or `assignee=` beside a box that speaks
      qualifiers; a filter click loses the view; a second filter row appears beside `q`.

- [ ] **Mine, Assignment, Mention and author.** Assigned to me, I opened and Mentioning me
      narrow exactly as `assignee:@me`, `author:@me` and `mentions:@me` typed by hand.
      Wrong if: a tab bar returns beside the box; a count promises more rows than the click
      shows.

- [ ] **A repository you cannot read.** Sign in as someone who cannot read a repository
      with open issues: nothing of it appears — no row, no count, no repository row — and
      a `?selected=` naming it opens nothing rather than saying it exists.
      Wrong if: a title, a count or a repository name leaks; the page fails instead.

- [ ] **The cap is stated.** With more repositories than the page reads, the footer says
      `first N repositories read`, and a repository the rail's cap left out can still be
      named in the box as `repo:owner/name`.
      Wrong if: the footer is silent about the cap; the rail's last row reads like the end
      of the list.

- [ ] **The switcher.** One segment per arrangement the page offers, in 0097's order, the
      current one marked. Switching keeps the rail, bar, pane and footer in place.
      Wrong if: a segment leads to a view the page does not draw; the switcher changes the
      record pane's record.

- [ ] **Empty, failed and narrow.** A query that matches nothing says so; a failed read is
      the pane's failure with a retry; at 1000 the rail steps behind **Filters**; at 375
      the record pane is the console's reading state and the back link returns the list.
      Wrong if: zero rows read as an outage; the back link leaves the page.

**Done when** a reader can triage, comment and close across two repositories without
opening either repository, in both themes, at 1280, 1000 and 375.
