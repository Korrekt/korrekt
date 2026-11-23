# 0070 — The issue search index is earned by numbers

- **Status:** Accepted
- **Date:** 2026-11-23

## Context

[0023](0023-search.md) made repository search FTS5 and left issue and pull search
scanning, because their matcher reads comments the index did not carry. The roadmap
named that as the open architectural trade. [0007](0007-persistence-rqlite.md) set the
trigger: `>100k records in one table` means the trade is paid.

`scripts/bench.ts` measures it at exactly that shape: 5,000 repositories, 100,000 issues
and 300,000 comments in one repository, 10,000 pulls. The machine and method are in
[performance.md](../performance.md).

One `GET /search/issues?q=needle` with a term matching about 1% of rows took:

- **254,836 ms** (`n=1`; five samples would have taken over twenty minutes) before the
  change.
- **25.1 ms at p95** (`n=20`) after it.

Two costs were inside that number. The route loaded every issue and every comment in
every readable repository — the projection [0007](0007-persistence-rqlite.md) removed —
and then asked each issue for its comments by walking the whole comment list, which is
quadratic in the discussion. The second is why even a grouped scan is not enough: at
100k issues the scan is still ~580 ms, and the question bounds the answer to ~25 ms.

## Decision

Issue and pull search use a **trigram FTS5 candidate index** inside the store. The route
still runs the same matcher over the records the index nominates; the index only decides
which subjects can possibly match.

- **Trigram, not word tokens.** The matcher is `String.includes`, so `eedl` must find
  `needle`. A word tokenizer would silently change the answer; the trigram tokenizer
  indexes every three-character sequence and therefore answers substring queries with
  the same case-insensitivity. A term shorter than three characters cannot be answered
  and falls back to the scan.
- **Fragments, not one document per subject.** An issue's title, its body and each
  comment are their own rows. Creating a comment touches only its own row, so two
  replicas commenting on one issue never rewrite the same document and never lose an
  index update to the other.
- **Maintained in the mutation's transaction.** `SqlCollection` appends the fragment
  statements to the same `driver.batch` as the record write. rqlite runs a batch as one
  transaction, so a comment cannot be visible without its index row, and a deleted issue
  cannot leave one behind ([0038](0038-audit-fail-closed.md)'s rule for audit records,
  applied to the index).
- **Backfilled by the script, gated by state.** Migration `0010-search-index.sql` creates
  the tables and records whether there was anything to derive. A fresh store is complete
  immediately, because it has nothing to derive and every later write maintains its own
  fragments. A store that already holds review records is marked incomplete; the route
  keeps scanning — slow but correct — until `scripts/backfill-search.ts` derives the index
  and marks it complete. The migration cannot do the derivation itself: a real instance's
  backfill in one request exceeds the store client's timeout, and a boot that fails is a
  worse answer than a search that is slow until the documented command is run.
- **The matcher still decides.** Qualifiers, negation, `in:`, ordering and the response
  shape are evaluated by `matchesSearchQuery` over the surviving records. The index is a
  superset filter, so it cannot invent or drop a result the matcher would have kept.
  The one place a fragment index is narrower is a term that spans the newline the matcher
  inserts between fields; a term with a newline falls back to the scan rather than being
  guessed at.

## Rejected alternatives

- **Word-token FTS5.** Faster and smaller, but `eedl` inside `needle` stops matching. A
  search answer that quietly changes is worse than a slow one.
- **One trigram document per subject, containing its comments.** Comment writes would
  have to read and rewrite the whole subject document. That read is outside the batch's
  transaction, so two replicas can each read the same text and the second overwrite the
  first — the stale-index bug the fragment design exists to avoid.
- **A normalized token table.** Viable, but it approximates substring matching (tokens,
  not n-grams) or needs a dictionary scan per term. FTS5 is already in the schema and
  verified in the pinned image; adding a second search mechanism to avoid it would be
  new code with the same class of edge cases.
- **An external search service.** Rejected by [0023](0023-search.md): another stateful
  service to back up and keep consistent, for a corpus that fits in the store.
- **Optimizing only the quadratic loop.** It brings 254 s down to a linear scan
  (~580 ms), which is above the 300 ms bar and grows with the table. The numbers say the
  index is earned, so the loop fix ships with it rather than instead of it.

## Consequences

- Search is proportional to matches rather than to records. p95 25.1 ms at the fixture
  volume, against 254,836 ms.
- A term shorter than three characters, a term containing a newline, and a query with no
  free text still scan. The bound is linear and documented in
  [performance.md](../performance.md); it gets its own decision if it is ever measured
  as a problem.
- The index stores the text a second time. At the fixture volume that is acceptable for
  the same reason the repository index is: it lives in the store that is already backed
  up and replicated, and it is derived state that the repair script can rebuild.
- The pinned rqlite image's SQLite has FTS5, the trigram tokenizer and JSON1. Verified in
  `rqlite/rqlite:10.7.4` (SQLite 3.54.1) and probed by an opt-in integration test, not
  assumed.
- Unrelated routes measured in the same run remain as recorded: the issue list slices a
  page after loading the collection, and repository counts list issues and pulls per
  repository. Both are COUNT/LIMIT work for a later decision, not search decisions.
