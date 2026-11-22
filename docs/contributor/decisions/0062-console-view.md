# 0062 — The console is the record view

- **Status:** Accepted; revised 2026-11-23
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

A directory is part of the same surface as a file: opening one keeps the rail and
changes the middle pane from code to a listing. The rail is the ref's tree, read one
level per directory between the root and the current path, expanded along that path,
and every row links to the directory or file it names. Opening a directory therefore
never leaves the console and never costs the reader their place.

History is the same surface again: a ref's commits are dense `.crow` rows, one commit
is the changed files in the rail and its patch in the middle, and editing a file keeps
the tree and puts the text where the code was. A commit is made by Korrekt through
Enroute's `CreateCommit`, never by a push, so a protected branch sends the edit to a
new branch and a pull request instead of refusing it.

Everything a tree can undergo happens in the same surface: the editor's file-name field
renames, a directory offers New file and Upload to anyone who can push, and a blob offers
Delete behind a confirmation. A rename is one commit holding a delete and a put, and one
drop of files is one commit rather than one per file, because that is what the person did.
The API enforces this — `previous_path` on `PUT /contents/*`, a required `sha` on
`DELETE /contents/*`, and a batch `POST /contents` the web uploader needs — so a script
gets the same policy without the console.

The former Page/Console switch, `?view=console|page`, and the localStorage view
preference are retired. They existed to choose between two renderings; there is now
one. Below 75rem the record pane drops; below 54rem the rail drops. The console
does not turn back into a separate page view.

## Consequences

- One rendering serves every record, so the page and console cannot disagree.
- The selection is a URL, so a triage session is linkable and restorable.
- A ref may contain slashes (`edit/octocat-1`) and so may the path after it, so the file
  routes resolve the split from the repository's refs, longest candidate first. Without
  that, the branch a proposed edit lands on is unreachable from the console that made it.
- Pagination is a link, not a client-side illusion: the address names the rows shown.
- The console reads its tree from `GET /git/trees/:sha`, one level per directory, and not
  from `/contents`. A directory there is a bare array — GitHub's shape — so it cannot say
  that the server stopped listing; Enroute truncates a tree that is too large. The tree API
  carries `truncated` and each entry's sha, which is also how the next level is named, so a
  listing can state its own limit instead of looking complete when it is not.
- The design reference has only console mocks for issues, pulls, files, history, commits, editing and uploading.
- A directory listing uses the console's own dense row (`.crow--file`): glyph, name, kind.
- The rail narrows the list and never repeats the context. The repository and the
  section tabs are the masthead's, so the rail holds the state, the labels, the reporter,
  the tree or the ref — a second "Repository" group was two links to the page you were on.
