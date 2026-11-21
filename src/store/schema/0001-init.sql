-- 0001: the first schema (0007). One row per stored record, so the collection
-- interface the application already uses keeps working while every record lives
-- in SQL. No triggers: the write path maintains `search_fts` in the same batch
-- as `records` and `search` (0023).

CREATE TABLE records (
  kind TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  doc TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, scope, id)
);

CREATE INDEX records_by_scope ON records (kind, scope, updated_at);

-- One sequence per (kind, scope, name). Allocation is a single upsert with
-- RETURNING, so two replicas cannot hand out the same number.
CREATE TABLE counters (
  kind TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (kind, scope, name)
);

-- Append-only. No code path updates a row here (0038).
CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  scope TEXT,
  target TEXT,
  ip TEXT,
  user_agent TEXT,
  detail TEXT NOT NULL
);

CREATE INDEX audit_by_time ON audit (at);

CREATE TABLE search (
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (kind, scope, id)
);

CREATE VIRTUAL TABLE search_fts USING fts5(
  title,
  body,
  content='search',
  content_rowid='rowid'
);

-- A queued unit of work claimed under a lease (0026). An expired lease is
-- reclaimable by any replica, so a replica dying loses no queue entry.
CREATE TABLE leases (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  state TEXT NOT NULL,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX leases_by_state ON leases (state, kind);
