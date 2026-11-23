-- 0010: the issue and pull search index (0023, 0070).
--
-- `/search/issues` used to read every issue, every comment and every review comment in
-- every readable repository, then evaluate GitHub's qualifiers in memory. At an imported
-- instance's volume that is seconds to minutes per query (docs/contributor/performance.md).
--
-- This is a *candidate* index, not a second matcher. It answers only "which subjects
-- could contain these words at all"; the route still loads the surviving records and runs
-- `matchesSearchQuery` over them, so qualifiers, negation, ordering and the response shape
-- are decided by the code that decided them before.
--
-- Trigram FTS5, because the matcher is substring-based (`String.includes`). A word
-- tokenizer would stop finding "eedl" inside "needle", which would be a silent change of
-- answer. The trigram tokenizer indexes every three-character sequence, so a term of three
-- characters or more is a substring query with the same case-insensitive answer the scan
-- gave. A shorter term cannot be answered by it, and the route falls back to the scan.
--
-- Fragments, not one document per subject: creating a comment must touch nothing but its
-- own row, or two replicas writing comments on one issue would have to rewrite the same
-- subject document and one would lose. Each fragment is maintained by the same SQL batch
-- as the record it describes (`SqlCollection`), which rqlite runs as one transaction.
--
-- The migration creates the tables and records whether there was anything to derive.
-- A store with no review records (a fresh install) is complete the moment it exists,
-- because every later write maintains its own fragments. A store that already holds
-- records is marked incomplete and the route keeps scanning until
-- `scripts/backfill-search.ts` has derived them. The migration cannot do that work
-- itself: one request carrying a backfill of a real instance would exceed the store
-- client's timeout, and a boot that fails is a worse answer than a search that is slow
-- until the operator runs the documented command.

CREATE TABLE issue_search (
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'pull')),
  scope TEXT NOT NULL,
  -- The issue or pull number, as a string: both views share one sequence.
  subject TEXT NOT NULL,
  field TEXT NOT NULL CHECK (field IN ('title', 'body')),
  text TEXT NOT NULL,
  PRIMARY KEY (kind, scope, subject, field)
);

CREATE VIRTUAL TABLE issue_search_fts USING fts5(
  text,
  content='issue_search',
  content_rowid='rowid',
  tokenize='trigram'
);

-- Comments and review comments are separate index rows. `source` is 0 for an issue or
-- pull comment and 1 for a review comment, because the matcher appends review comments
-- after the discussion and a review comment's id can collide with a comment's.
CREATE TABLE issue_comment_search (
  scope TEXT NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('issue', 'pull')),
  subject TEXT NOT NULL,
  source INTEGER NOT NULL CHECK (source IN (0, 1)),
  id TEXT NOT NULL,
  author TEXT NOT NULL,
  at INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (scope, subject_kind, subject, source, id)
);

CREATE INDEX issue_comment_search_by_subject
  ON issue_comment_search (scope, subject_kind, subject, source, at, id);

CREATE VIRTUAL TABLE issue_comment_search_fts USING fts5(
  text,
  content='issue_comment_search',
  content_rowid='rowid',
  tokenize='trigram'
);

-- 1 means "the index describes every record". A fresh store has nothing to derive, so
-- it starts complete and the write path keeps it that way. An upgraded store starts at 0
-- and `scripts/backfill-search.ts` is what moves it.
CREATE TABLE search_index_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  complete INTEGER NOT NULL CHECK (complete IN (0, 1))
);

INSERT INTO search_index_state (id, complete)
VALUES (
  1,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM records
       WHERE kind IN ('issues', 'pulls', 'comments', 'reviewComments')
       LIMIT 1
    ) THEN 0
    ELSE 1
  END
);
