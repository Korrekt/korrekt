-- 0008: references written in a record's text (0071).
--
-- One row per reference a body or comment makes. The write path replaces the rows for the
-- text it is saving in the same transaction as the record, so the table is an index of what
-- was written and never a scan of every body. `via_kind`/`via_id` name the text that
-- carried the reference, which is what makes an edit or a delete exact: a comment's rows go
-- when the comment does, without touching the rows another comment contributed.
--
-- `subject_number` is the record the rows are shown on. Issue and pull numbers share one
-- sequence, so a number identifies a subject without also needing its kind, and a comment's
-- subject is the record it replies to.
--
-- `target_scope` is a repository key: `acme/widgets#3` written in another repository keeps
-- naming that repository, so the console can link it without pretending to know a title it
-- has no permission to read.
CREATE TABLE issue_links (
  scope TEXT NOT NULL,
  subject_number INTEGER NOT NULL,
  via_kind TEXT NOT NULL CHECK (via_kind IN ('issues', 'pulls', 'comments')),
  via_id TEXT NOT NULL,
  target_scope TEXT NOT NULL,
  target_number INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (scope, via_kind, via_id, target_scope, target_number)
);

-- Answers the record pane: the references recorded for one record, in one read.
CREATE INDEX issue_links_by_subject
  ON issue_links (scope, subject_number, target_scope, target_number);
