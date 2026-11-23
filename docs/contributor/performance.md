# Performance at an imported volume

The question is not "is this fast on a demo". It is "what happens the day a real
instance is imported", which is the day [0007](decisions/0007-persistence-rqlite.md)'s
`>100k records in one table` trigger fires and [0023](decisions/0023-search.md)'s open
trade — issue and pull search reading the projection rather than an index — stops being
theoretical.

This page records the measurement. The harness is `scripts/bench.ts`; the decisions it
produced are [0070](decisions/0070-search-index-is-earned-by-numbers.md) (the search index)
and [0072](decisions/0072-list-pages-are-asked-of-the-store.md) (the list endpoints).

## Machine and method

|             |                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------- |
| Machine     | Intel Core Ultra 7 258V, 8 logical CPUs, 30.8 GiB, Linux x64                                                |
| Runtime     | Bun 1.4.4, `bun:sqlite` (SQLite 3.53.4), in process                                                         |
| Store       | the same `SqlDriver` the tests use, over a file in a fresh temporary directory                              |
| Application | `createApp` with `ApiDeps` and the SQL store; requests go through `app.request`                             |
| Fixture     | 5,000 repositories; 100,000 issues, 300,000 comments and 10,000 pulls in `bench/main`; 10,000 notifications |
| Samples     | 2 warmups, 20 measured requests per scenario, 30 s budget, 60 s per-sample cap                              |
| Percentiles | linear interpolation over the sorted samples                                                                |

Reproduce with:

```sh
bun scripts/bench.ts                 # the table below
bun scripts/bench.ts --only issue-search --json
bun scripts/bench.ts --issues 20000 --comments 60000 --iterations 5
```

The requests, exactly:

| Scenario              | Request                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| Issue list, page 1    | `GET /api/v3/repos/bench/main/issues?state=all&per_page=100&page=1`                                      |
| Issue list, page 1000 | same, `page=1000`                                                                                        |
| Issue search          | `GET /api/v3/search/issues?q=needle+repo:bench/main&per_page=30`                                         |
| Code search           | `GET /api/v3/search/code?q=needle`                                                                       |
| Commit search         | `GET /api/v3/search/commits?q=needle`                                                                    |
| Notifications         | `GET /api/v3/notifications?per_page=50`                                                                  |
| Repository list       | `GET /api/v3/repositories?per_page=100` (there is no `/api/v3/repos` route; this is the repository list) |
| Projection load       | first `issues.list() + comments.list() + pulls.list()` for `bench/main`, no request                      |

The issue search carries `repo:bench/main` so the number describes the repository that
holds the 100,000 issues rather than mostly-empty repositories. An unscoped query still
reads repository metadata once per registry key, which is a separate cost and is called
out below.

The fixture is deterministic. Seeding writes the same rows `SqlCollection.put` writes
(a `records` row plus its search document) and derives both FTS indexes once at the end;
it does not exercise the write path, because this measures reads. The seeded database is
removed on exit unless `--keep` is given.

The app runs with a usage store that allows every request. The budget has its own tests,
and this fixture's clock is frozen, so a fixed window never rolls: with the real store,
0069's thirty-a-minute search bucket refuses the thirty-first search sample and the run
stops with a 429 that says nothing about the route being measured.

Two things this is not:

- **Not a cold-cache measurement.** The rows are written and then read in the same
  process, so the OS page cache is warm. Treat these as a lower bound. The change that
  matters — 254,836 ms to 25.1 ms — is far larger than cache warming.
- **Not an end-to-end HTTP measurement.** There is no TLS, proxy or network, and no Raft
  round trip for each statement. On rqlite, add the store round trip per statement: the
  search route reads repository metadata once per registry key, and the index path reads
  records in chunks of 500.

## Numbers

Before the index (harness commit `9c09c0e`, which is the code before 0070):

| Scenario                                    |   n |    p50 ms |    p95 ms |    p99 ms |
| ------------------------------------------- | --: | --------: | --------: | --------: |
| Issue list, page 1 (`state=all`, 100/page)  |  20 |     551.1 |     581.4 |     592.0 |
| Issue list, page 1000                       |  20 |     565.3 |     597.1 |     638.8 |
| Issue search, one text term                 |   1 | 254,836.2 | 254,836.2 | 254,836.2 |
| Code search                                 |  20 |       6.1 |       6.4 |       6.5 |
| Commit search                               |  20 |       0.4 |       0.5 |       0.5 |
| Notifications                               |  20 |      12.7 |      17.0 |      21.8 |
| Repository list (`/repositories`, 100/page) |  20 |     742.9 |     802.1 |     824.5 |
| Projection load (first full read)           |   1 |     543.9 |         — |         — |

After the index (0070):

| Scenario                                    |   n | p50 ms | p95 ms | p99 ms |
| ------------------------------------------- | --: | -----: | -----: | -----: |
| Issue list, page 1                          |  20 |  555.2 |  581.0 |  598.1 |
| Issue list, page 1000                       |  20 |  547.5 |  579.0 |  591.9 |
| Issue search, one text term                 |  20 |   24.1 |   25.1 |   25.1 |
| Code search                                 |  20 |    6.1 |    6.6 |    6.7 |
| Commit search                               |  20 |    0.3 |    0.4 |    0.5 |
| Notifications                               |  20 |   13.0 |   15.4 |   20.4 |
| Repository list (`/repositories`, 100/page) |  20 |  710.4 |  789.4 |  800.3 |
| Projection load (first full read)           |   1 |  555.6 |      — |      — |

The issue search baseline is one sample, not twenty. One request took four minutes and
fifteen seconds; five of them would have taken over twenty minutes and told a reader
nothing the first did not. The `n` column is there so this is not mistaken for a
distribution.

## The list endpoints, paged (0072)

The 0070 measurement left two routes owing: the issue list sliced a page out of the whole
collection, and the repository list answered open counts by listing both collections per
repository. Both were fixed in the same class of change — ask the store for the page, not
the table — so they are recorded together, with the baseline re-measured today on the same
harness and machine as the run above.

Before (the code 0070 shipped, re-run for this table on the same machine):

| Scenario                                    |   n | p50 ms | p95 ms | p99 ms |
| ------------------------------------------- | --: | -----: | -----: | -----: |
| Issue list, page 1 (`state=all`, 100/page)  |  20 |  510.4 |  552.4 |  582.7 |
| Issue list, page 1000                       |  20 |  503.3 |  549.6 |  554.0 |
| Repository list (`/repositories`, 100/page) |  20 |  668.6 |  808.9 |  828.0 |

After (0072):

| Scenario                                    |   n | p50 ms | p95 ms | p99 ms |
| ------------------------------------------- | --: | -----: | -----: | -----: |
| Issue list, page 1                          |  20 |    8.3 |   10.0 |   10.0 |
| Issue list, page 1000                       |  20 |   54.9 |   64.7 |   67.1 |
| Issue search, one text term                 |  20 |   28.0 |   37.9 |   43.9 |
| Code search                                 |  20 |    7.0 |   10.3 |   11.0 |
| Commit search                               |  20 |    0.4 |    0.4 |    0.5 |
| Notifications                               |  20 |   11.3 |   14.8 |   15.1 |
| Repository list (`/repositories`, 100/page) |  20 |   65.2 |   70.6 |   76.3 |
| Projection load (first full read)           |   1 |  594.2 |      — |      — |

Two repeated runs of the list scenarios moved p95 to 11.2 / 59.4 / 77.7 — the same numbers
within this machine's noise. The search and notification lines did not change with this
work: they were re-run because the fixture now carries two more indexes, and their spread
(issue search 26.8–37.9 p95, code search 8.8–12.8) is the noise floor of a run this short.
`projection-load` is unchanged because nothing it reads changed.

## What the numbers say

- **Issue search was the debt, and it was two debts.** The route loaded every issue and
  every comment in every readable repository, then asked each issue for its comments by
  walking the whole comment list — quadratic in the discussion. One request at 100k
  issues and 300k comments took **254.8 s**. With the trigram candidate index and a
  comment map read once, p95 is **25.1 ms**: under the 300 ms bar by a factor of twelve,
  and under the old number by a factor of 10,000.
- **The grouped scan was part of the fix, not a tuning trick.** Even without the index,
  reading each collection once instead of once per subject is the difference between
  `issues × comments` and `issues + comments`. The index is what makes the remaining
  work proportional to the _matches_, not the table.
- **Issue list was two whole-collection reads, and LIMIT alone was not the fix.** Page 1
  and page 1000 cost the same (~550 ms p95) because the route loaded the repository's
  issues, sliced a page, and then also read every comment in the repository to count the
  page's discussion: 120 ms for the issues and 326 ms for the comments at this volume.
  Paging the issues in SQL takes the first to ~0 ms; the counts had to become a query of
  their own. Both are gone (0072): **10 ms** p95 for page 1 and **65 ms** for page 1000,
  where the offset walks the index instead of sorting the table.
- **Code and commit search are already bounded scans.** 10 ms and 0.5 ms are the
  documented caps (500 files, 500 commits, 100 results) doing their job. They do not
  degrade with the record count because they never read the store's rows.
- **The repository list was dominated by its own page size, not by its counts.** The
  diagnosis in 0070 was wrong: the route built a full repository document — counts,
  owner, sixty URL fields — for **every** repository in the registry before keeping a
  hundred, and re-resolved the caller's access per repository, which reads every group
  roster per row. Answering open counts with `count({state:'open'})` removes a
  collection read per repository, and building only the page's documents removes the
  other 4,900 documents: **71 ms** p95, down from 809 ms. What is left is roughly the
  open-count query on the one repository holding 110k records (~50 ms); an index on the
  `state` field answers it, but it made the issue page ten times slower, so it is not
  there (0072).
- **The "projection load" line is the old shape, measured once.** The SQL store has no
  projection, so this is the first full read of the big repository's review state —
  410,000 records decoded in ~590 ms. It is what the scanning search paid on _every_
  request, on top of the quadratic loop.

## The remaining bound

The list routes still fall back to the scan in three cases, all deliberate:

- **A parameter the route does not model** — a free-text term, or a parameter added to the
  URL by a client. The route cannot know what an unknown parameter means, so it answers
  from the scan, which is the code it always ran.
- **A label `NOCASE` cannot fold.** SQLite's `NOCASE` folds ASCII; the route compares
  `toLowerCase`. A label with a non-ASCII letter (`büg`) selects a different set under the
  two rules, so it takes the scan rather than being answered slightly wrong.
- **`milestone=` naming something that is not a number.** The scan compares against `NaN`
  and keeps nothing; only the scan can say that.

A deep page still costs the offset: 100 would be the same ~10 ms at any depth, but 1000 is
~65 ms because the index is walked past 99,900 rows first. That is linear in the page
number, not in the collection's size per request, and 1000 pages is the deepest a client
should ask for.

`/search/issues` still falls back to the scan in two cases, both deliberate:

- **No free-text term.** A qualifier-only query (`assignee:octocat is:open`) has nothing
  for the index to narrow. It reads the projection — issues and, only when the query can
  use them, comments, milestones and reviews. That is now linear, not quadratic, and
  ~580 ms p95 at 100k issues in this fixture.
- **A term shorter than three characters**, or one containing a newline. A trigram index
  cannot answer the first, and the second could match across the field separator the
  matcher inserts.

If any of these becomes a measured problem, it gets its own measurement and its own
decision.

An instance that is upgraded with data already in the store takes the scan path until
`bun scripts/backfill-search.ts` has run once: migration 0007 marks such a store
incomplete rather than deriving the index inside the boot-time migration. A fresh install
needs no step, because it has nothing to derive and every write maintains its own
fragments.

## The pinned rqlite image

The index relies on three SQLite features, verified in `rqlite/rqlite:10.7.4` (SQLite
3.54.1) rather than assumed:

```sh
PRAGMA compile_options;                                -- ENABLE_FTS5
SELECT json_extract('{"a":7}', '$.a');                 -- 7
CREATE VIRTUAL TABLE probe USING fts5(text, tokenize='trigram');
SELECT count(*) FROM probe WHERE probe MATCH '"eedl"'; -- substring, not a word prefix
```

Migration 0011 adds a fourth dependency: an expression index over a document field, and a
partial index whose predicate the planner has to prove. Both are ordinary SQLite, but the
paged list is worth nothing if the image refuses them, so the same opt-in test
(`tests/store-rqlite.integration.test.ts`, `KORREKT_INTEGRATION=1`) creates one of each and
asserts that `EXPLAIN QUERY PLAN` names the index.
