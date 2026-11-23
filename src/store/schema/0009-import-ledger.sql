-- 0009: the import ledger (0068).
--
-- Import is resumable because every imported record can be traced back to one source
-- object. The key is what the source calls the object, not what Korrekt called it: a
-- second run asks this table before writing, so an interrupted run continues instead of
-- duplicating, and a record that changed upstream is found as "already imported" rather
-- than overwritten.
--
-- `target_id` and `target_number` are recorded so an operator can answer "where did this
-- come from?" without reading logs. `source_updated_at` is the source's own timestamp at
-- the time of import; a later run compares it and can report a changed upstream record
-- without touching it.
--
-- The author map is a file an administrator passes on the command line, re-read each run,
-- so it needs no table here.
CREATE TABLE import_ledger (
  source_base TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  repository TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_number INTEGER,
  source_updated_at INTEGER,
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (source_base, source_type, source_id)
);

-- "What was imported into this repository, and how many of each kind?" is the operator's
-- first question after a run; the primary key cannot answer it.
CREATE INDEX import_ledger_by_repository ON import_ledger (repository, source_type);
