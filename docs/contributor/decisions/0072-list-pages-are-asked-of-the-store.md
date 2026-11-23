# 0072 — The list pages are asked of the store, not sliced out of the table

- **Status:** Accepted
- **Date:** 2026-11-23

## Context

[0070](0070-search-index-is-earned-by-numbers.md) measured the endpoints it did not change
and left two of them owing: the issue list was ~580 ms p95 at 100k issues because it loaded
the repository's whole issue collection and kept one page, and the repository list was
~790 ms p95 because `repositoryJson` answered open counts by listing both collections for
every repository. Both were recorded in
[performance.md](../performance.md) as COUNT/LIMIT work for a later decision.

The measurement also showed that "LIMIT/OFFSET plus a count" was not the whole answer:
326 ms of the issue list's 580 ms was the route reading all 300,000 comments to count the
hundred it was returning. A page that stops at 100 rows but still reads the discussion has
not become a page.

## Decision

A list route asks the store for its page, and a page and its total evaluate **the same
filter**, declared once.

- **One filter shape, two evaluators.** `RecordFilter` (`src/store/types.ts`) is the
  narrow set the REST list routes can express: state, labels, milestone, assignee, author,
  head, base. `SqlCollection.listPage` compiles it to SQL; `count` compiles the same
  object, so a page and the `Link` header cannot describe different sets. The routes keep
  their original in-memory filter as `selectIssues`/`selectPulls`, which is used whenever
  SQL cannot mean exactly the same thing.
- **The scan stays, deliberately.** A parameter the route does not model, a label whose
  case folding differs between SQLite's `NOCASE` (ASCII) and `toLowerCase`, or a `milestone`
  that is not a number, takes the in-memory path. The route answers the question it was
  asked either way; it does not drop a filter it could not express.
- **Ordering repeats the stable sort.** The routes sorted a stable array whose input was
  `list()`'s order (`updated_at ASC, id ASC`), so two records with equal sort keys kept
  that order. `listPage` orders by the requested key and then by `updated_at ASC, id ASC`,
  which is what makes a page byte-identical rather than merely equivalent.
- **Counts are counts.** `repositoryJson` answers `open_issues_count` with
  `count({state:'open'})`, milestones answer open and closed with two counts cached per
  milestone on a page, and a page of issues asks for its own comments in one grouped
  query. Listing a collection to count it is what the numbers said to remove.
- **The page is what gets JSON.** The repository list built a full document for every
  repository in the registry before keeping a hundred, and re-resolved the caller's access
  per repository — a store read of every group roster per row. It now sorts metadata and
  builds documents for the returned page, with access resolved once.
- **Two indexes, no data change (0011).** `records_by_scope_created` makes an ordered page
  an index walk that stops at the last row it needs; without it SQLite sorted all 100k
  issues per request. `records_comments_by_subject` is an expression index over
  `json_extract(doc, '$.subjectNumber')` (partial on `kind = 'comments'`), which turns the
  comment counts for a page from a scan of every comment into a lookup. The count query
  writes `kind = 'comments'` as a literal so the planner can prove the partial predicate.

## Rejected alternatives

- **`LIMIT/OFFSET` only.** It takes the issue list from ~550 ms to ~450 ms, because the
  comment list dominates. The measurement says the counts are the cost, so they moved too.
- **Maintaining `commentCount` on the issue record.** The JSON must say what the comments
  say; the stored `commentCount` is not maintained by comment writes today (it is only a
  `sort=comments` key), and making it authoritative would change stored behaviour and need
  a backfill for existing rows. One grouped count per page is cheaper than a repair script.
- **Ordering by `json_extract(doc, '$.createdAt')`.** Correct and ~250 ms at 100k rows: the
  expression is evaluated per row before the sort. `created_at`/`updated_at` are columns
  the record's own fields are written into by `stamps()`, and `list()` already orders by
  `updated_at`, so the page reads the column.
- **A partial index on `kind` for the sort indexes.** The page binds `kind` as a parameter,
  and SQLite cannot prove a parameter is in the partial predicate. A non-partial index on
  `(kind, scope, …)` is usable; the comment index, whose query knows its kind, is partial.
- **An index on the `state` document field.** Measured and rejected. It answers
  `count({state})` from the index (~50 ms of the repository list at this volume), but the
  paged issue list went from 11 ms to **95 ms** p95: the planner chose it for
  `ORDER BY created_at … LIMIT 100` and sorted 100k rows instead of walking
  `records_by_scope_created`. The page is every issue-list request; the count is one
  repository-list request.
- **Building every repository document and caching it.** The counts would still be read for
  every repository on every request, and a cache would have to be invalidated by issue and
  pull writes. Paginating first needs no cache.

## Consequences

- Issue list p95 at the fixture volume: 552 ms to **10 ms**; page 1000: 550 ms to
  **65 ms**. Repository list: 809 ms to **71 ms**. Recorded with the machine, the method
  and the repeated runs in [performance.md](../performance.md).
- Search and notification numbers did not move: the fixture carries two more indexes, and
  their p95 stayed inside the run-to-run spread.
- A deep page pays its offset — an index walk past 99,900 rows — so it is linear in the
  page number and not in the collection's size per request.
- An upgraded store builds the two indexes on the migration boot, once. Nothing stored
  changes: both are derived from `records`.
- The fallback is not dead code and must not be deleted: it is the answer for any filter
  SQL cannot express, and the tests assert it still runs.
