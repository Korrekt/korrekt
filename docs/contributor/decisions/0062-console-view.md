# 0062 — The console is a view any page can adopt

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Triage is a mode of working, not a page: a list on the left, the selected item in
the middle, its detail on the right. Building it once as a separate screen means
building each list twice.

## Decision

The console is a view of an existing page: `?view=console`, with `?selected=N`
choosing the middle item. It provides a rail, a content column, a side panel and a
status bar, and every page may adopt it without a second route or rendering path.
Below 75rem the rails drop and it becomes the page view.

## Consequences

- One page implementation serves both readings, so they cannot disagree.
- The selection is a URL, so a triage session is linkable and restorable.
- A page that has no meaningful side panel simply does not offer the view.
