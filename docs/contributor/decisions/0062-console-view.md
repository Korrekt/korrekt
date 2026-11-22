# 0062 — The console is the record view

- **Status:** Accepted; revised 2026-11-22
- **Date:** 2026-11-21

## Context

Triage is a mode of working, not a page: a list on the left, the selected item in
the middle, its detail on the right. Building it once as a separate screen means
building each list twice. Building both a page rendering and a console rendering
means keeping two layouts correct for the same records.

## Decision

The console is the only rendering for record lists (issues, pull requests) and for
file pages. It provides a rail, a content column, a side panel and a status bar.
`?selected=N` chooses the middle item. The first ten rows are shown; `?limit=N`
reveals more, and the footer names how many are shown. Counts are read from both
open and closed records so the rail and tabs are accurate even while one state is
filtered.

The former Page/Console switch, `?view=console|page`, and the localStorage view
preference are retired. They existed to choose between two renderings; there is now
one. Below 75rem the record pane drops; below 54rem the rail drops. The console
does not turn back into a separate page view.

## Consequences

- One rendering serves every record, so the page and console cannot disagree.
- The selection is a URL, so a triage session is linkable and restorable.
- Pagination is a link, not a client-side illusion: the address names the rows shown.
- The design reference has only console mocks for issues, pulls and files.
