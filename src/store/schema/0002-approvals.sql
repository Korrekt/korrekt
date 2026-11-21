-- 0002: approval rules as settings (0032), evaluated per path (0034) with one
-- capacity per person per pull request (0030).
--
-- A rule is repository-scoped, never branch-scoped (0033): `scope` is the
-- repository key. `mode` is one of floor, fallback, path and exclusive; the
-- floor is stored as an ordinary row with mode 'floor' and an empty pattern so
-- the settings page, the API and the evaluator read one shape.

CREATE TABLE approval_rules (
  scope TEXT NOT NULL,
  id TEXT NOT NULL,
  pattern TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK (mode IN ('floor', 'fallback', 'path', 'exclusive')),
  count INTEGER NOT NULL CHECK (count >= 1),
  optional INTEGER NOT NULL DEFAULT 0 CHECK (optional IN (0, 1)),
  label TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, id)
);

CREATE INDEX approval_rules_by_scope ON approval_rules (scope, mode, pattern);

-- Who may approve a rule (0029): any user or team, regardless of repository role.
-- `subject` is a login for a user and a `group/slug` id for a team.
CREATE TABLE approval_rule_approvers (
  scope TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'team')),
  subject TEXT NOT NULL,
  PRIMARY KEY (scope, rule_id, kind, subject),
  FOREIGN KEY (scope, rule_id) REFERENCES approval_rules (scope, id) ON DELETE CASCADE
);

CREATE INDEX approval_rule_approvers_by_rule ON approval_rule_approvers (scope, rule_id);

-- One approval is evidence for exactly one requirement (0030). The primary key
-- is the person, not the requirement: switching capacity moves the row instead
-- of adding a second approval, and the floor counts the distinct people here
-- (0036). `capacity` is `floor` or `rule:<id>`; `rule_id` is null for the floor.
-- `head_sha` is what targeted dismissal compares against (0037).
CREATE TABLE approval_satisfactions (
  scope TEXT NOT NULL,
  pull_number INTEGER NOT NULL,
  rule_id TEXT,
  approver TEXT NOT NULL,
  capacity TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  satisfied_at INTEGER NOT NULL,
  PRIMARY KEY (scope, pull_number, approver)
);

CREATE INDEX approval_satisfactions_by_capacity
  ON approval_satisfactions (scope, pull_number, capacity);
