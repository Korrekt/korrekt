-- 0014: a relation between two issues, either end possibly in another repository (0110).
--
-- 0082 and 0093 kept the relation inside the repository's own records, which was safe only
-- because both ends had to be in that repository. A row that names two repositories can
-- live in neither: the blocked issue's repository would answer "blocked by" and the
-- blocker's would answer "blocking", and the half kept in one of them leaves the other
-- side scanning every repository it can see. 0023 and 0071 refuse that scan, so the row
-- names both ends by `(repository key, number)` and this table belongs to neither.
--
-- The id is the pair, so adding the same relation twice is the same row rather than a
-- duplicate; the CHECK holds the id to the columns, so a row cannot name ends other than
-- the ones it is looked up by. `kind` is checked here because a second kind is a decision
-- (0110), not a value a caller may invent.
--
-- Nothing cascades, as with 0082: a deleted issue leaves the rows naming it, and a row
-- whose end no longer resolves is not drawn.
CREATE TABLE issue_relations (
  id TEXT NOT NULL PRIMARY KEY CHECK (
    id = kind || ':' || from_scope || '#' || from_number
                  || '>' || to_scope || '#' || to_number
  ),
  kind TEXT NOT NULL CHECK (kind IN ('blocks', 'subtask')),
  -- The near end: the blocker for `blocks`, the parent for `subtask`.
  from_scope TEXT NOT NULL,
  from_number INTEGER NOT NULL,
  -- The far end: the issue being blocked, or the child.
  to_scope TEXT NOT NULL,
  to_number INTEGER NOT NULL,
  version INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- One index per end. `touching` asks both in one statement, and SQLite's multi-index OR
-- reads each arm through its own index, so "what does this wait on", "what waits on this",
-- "who are the parents" and "who are the children" are lookups and never a scan of the
-- table they share with every other repository (0110).
CREATE INDEX issue_relations_by_from ON issue_relations (from_scope, from_number);
CREATE INDEX issue_relations_by_to ON issue_relations (to_scope, to_number);
