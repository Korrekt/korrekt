-- 0004: the per-repository CI push policy (0046).
--
-- A CI job's capability may push only what this table says it may, and `pre_receive`
-- enforces it, so a capability is not a way around branch protection. A repository with no
-- row is deny-all: "we never configured CI pushes" and "CI may push anywhere" must not be
-- the same answer. The rule list is read as a whole on every CI push and is small, so it
-- lives in one JSON document rather than a second table to join.
CREATE TABLE ci_push_policy (
  repo TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  doc TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Reads are on the push path and index by primary key; this one is for the administrative
-- listing ("which repositories have CI push configured?").
CREATE INDEX ci_push_policy_by_updated ON ci_push_policy (updated_at);
