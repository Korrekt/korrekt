# Performance at an imported volume

The question is not "is this fast on a demo". It is "what happens the day a real
instance is imported", which is the day [0007](decisions/0007-persistence-rqlite.md)'s
`>100k records in one table` trigger fires and [0023](decisions/0023-search.md)'s open
trade — issue and pull search reading the projection rather than an index — stops being
theoretical.

This page records the measurement. The harness is `scripts/bench.ts`; the decision it
produced is [0070](decisions/0070-search-index-is-earned-by-numbers.md).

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
- **Issue list is not an index question.** Page 1 and page 1000 cost the same (~580 ms
  p95) because the route loads the repository's issues and then slices a page. The honest
  next step is `LIMIT/OFFSET` in SQL plus a count, not another index. At 100k issues it is
  still under a second; it is the next thing to measure, not the next thing to build.
- **Code and commit search are already bounded scans.** 6.6 ms and 0.4 ms are the
  documented caps (500 files, 500 commits, 100 results) doing their job. They do not
  degrade with the record count because they never read the store's rows.
- **The repository list is dominated by its counts.** `repositoryJson` answers open issue
  and pull counts by listing both collections for every repository, so one repository
  with 110k records sets the cost: ~790 ms p95 for a page of 100. That is a COUNT query
  away, and is recorded here rather than fixed in the search workstream.
- **The "projection load" line is the old shape, measured once.** The SQL store has no
  projection, so this is the first full read of the big repository's review state —
  410,000 records decoded in ~550 ms. It is what the scanning search paid on _every_
  request, on top of the quadratic loop.

## The remaining bound

`/search/issues` still falls back to the scan in two cases, both deliberate:

- **No free-text term.** A qualifier-only query (`assignee:octocat is:open`) has nothing
  for the index to narrow. It reads the projection — issues and, only when the query can
  use them, comments, milestones and reviews. That is now linear, not quadratic, and
  ~580 ms p95 at 100k issues in this fixture.
- **A term shorter than three characters**, or one containing a newline. A trigram index
  cannot answer the first, and the second could match across the field separator the
  matcher inserts.

If either becomes a measured problem, it gets its own measurement and its own decision.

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

The FTS5 check is also an opt-in integration test (`tests/store-rqlite.integration.test.ts`,
`KORREKT_INTEGRATION=1`), alongside the trigram and JSON1 probes it now carries.
