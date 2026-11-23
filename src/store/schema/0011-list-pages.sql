-- 0011: the indexes the list routes pin (performance.md).
--
-- `SqlCollection.listPage` asks the store for one page instead of every record, but the
-- only index on `records` (0001) orders by `updated_at`. A page ordered by `created_at` —
-- the default — still read and sorted every row: 83 ms at the measured 100k issues, and
-- 139 ms for a deep page. This index makes the same page an ordered walk that stops at the
-- last row it needs, so its cost no longer grows with the collection.
--
-- The second index is an expression index because a comment's subject is a document
-- field, not a column. Reading all 300,000 comments to count them per issue was 326 ms of
-- the issue list; the same counts for a page of a hundred issues are one grouped query
-- over this index. `kind = 'comments'` is a literal in that query, which is what lets
-- SQLite prove the partial index applies.
--
-- Neither index changes a stored byte: both are derived from `records`, and a rebuild
-- produces the same answer. A store that already holds data builds them on the migration
-- boot, once.
CREATE INDEX records_by_scope_created ON records (kind, scope, created_at);

CREATE INDEX records_comments_by_subject
  ON records (scope, json_extract(doc, '$.subjectType'), json_extract(doc, '$.subjectNumber'))
  WHERE kind = 'comments';
