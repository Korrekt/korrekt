# 0071 — Linked is recorded when text is written, not scanned when it is read

- **Status:** Accepted (cross-repository clause superseded by
  [0090](0090-a-reference-is-drawn-only-when-it-resolves.md))
- **Date:** 2026-11-23

## Context

`STATUS.md` carried one piece of console state as owed: the **Linked** fact row in
`mocks/console-issues.html`, which names another record the issue's text refers to. It was
left owed because the obvious implementation — read every issue, pull and comment body, and
grep it — is the same class of scan the roadmap names as a weakness and that
[0023](0023-search.md) exists to avoid. A body list is not indexed by reference; the read
would grow with the repository and run on every page view.

The other option was to drop the row. That would be honest about the cost but wrong about
the value: the claim `blocks #42` is exactly the kind of thing a triage console should
surface, and the product already stores the text that made it.

The substrate can answer this differently: a reference is a fact about a body, so it can be
**recorded when the body is written**, in the same transaction, and read back by a key. That
is an index, not a scan — the same trade 0023 makes for search, and the one D7's one-writer
store makes cheap.

## Decision

A reference is recorded on write, into `issue_links` (`src/store/schema/0008-issue-links.sql`).

- **What counts as a reference.** `#42`, and `owner/repo#42` for another repository. A
  reference must stand on its own: a `#` reached through a word, a slash, an `&` or an `=` is
  not one (a heading, a URL fragment, an HTML entity, a query string). Fenced blocks and
  inline code spans are stripped first, because a shell comment in an example is not a link.
  `#0` is not a record. One body records at most fifty references; a pasted log with a
  thousand `#1`s must not turn one write into an unbounded batch.
- **Where it is recorded.** The link rows are written by the same collection write that
  stores the text, inside the same driver batch: an issue or pull body, and a comment. Every
  path — REST, GraphQL, the web forms, policy and CI — writes through that collection, so
  none of them can forget, and no code outside the store parses markdown.
- **What a row says.** The repository that holds the text, the record the text is shown on
  (`subject_number`), the text that carried it (`via_kind`, `via_id`), and the target the
  reference names. `via` is what makes an edit or a delete exact: replacing a body replaces
  its rows, deleting a comment removes the rows that comment contributed and no others.
- **A record does not link to itself.** The pane would draw the record beside its own title,
  and nobody wrote that as a link.
- **The row is drawn on the record whose text made it, not on the record it names.** A
  reference is its author's claim; drawing it on the target would report a claim the target
  never made, and would need a second index for the reverse direction that nothing else
  reads.
- **Reading is one indexed lookup.** `GET /repos/:owner/:repo/issues/:number/links` answers
  the rows for one record. Same-repository targets are resolved to their title, kind and
  state, because that is two primary-key reads by number. A target that no longer exists is
  dropped — a link to a deleted record is not a fact about anything. Another repository's
  record is never read, so a cross-repository reference is drawn as the name the author
  wrote (`other/repo#9`) and not as a link with a title this repository has no permission to
  know.

## Consequences

- The row appears in both console record panes — the issue's facts and the pull's facts —
  and nowhere else; the mock draws it exactly where the product now does.
- The console reads it only when a record is selected, the same way it reads that record's
  comments. A failed read leaves the record and its conversation readable and says in the
  fact row that the references could not be read.
- **No backfill.** Korrekt has not shipped, so every stored body is development data; a
  record written before this change shows no links until it is edited. The alternative — a
  one-time pass over every body on boot — is the scan this decision exists to avoid, and it
  would run once per deployment to fill a pane that is empty for a reason.
- A reference is not a notification and not a timeline. Recording it does not open a
  subscription or a cross-reference entry in the other record's thread; that is a different
  decision about a different read.
- The link rows survive the deletion of their target. They cannot be drawn (the number no
  longer resolves) and they go when the text that made them is rewritten. Cleaning them up
  would need either a cascade or a second write on delete, and neither buys a pane anything.
- The migration is 0008, the next number after 0069's `api_usage` table. Parallel
  workstreams numbered theirs from 0007 on their own branch, because `migrate()` refuses a
  gap; integration renumbers the union, and this file was renamed there.
