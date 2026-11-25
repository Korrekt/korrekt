-- 0013: a reference written after a closing keyword (0078).
--
-- `Fixes #12` is not the same claim as `see #12`: the first says the merge should close the
-- issue. That intent is read from the text once, when the text is written, and recorded
-- here; the merge then reads this column instead of re-parsing the body (0071's rule for
-- every reference).
--
-- Existing rows are not reinterpreted: their text is not kept, and a body edited after this
-- migration records the flag. Nothing shipped, so the only rows are development data.
ALTER TABLE issue_links ADD COLUMN closes INTEGER NOT NULL DEFAULT 0;

-- Answers the merge: the issues a pull's own text asks to close.
CREATE INDEX issue_links_by_closing
  ON issue_links (scope, subject_number, closes);
