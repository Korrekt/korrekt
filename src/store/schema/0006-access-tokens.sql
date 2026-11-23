-- 0006: personal access tokens are registry rows (0067).
--
-- The secret itself is never here: `token_hash` is SHA-256 of the full token string, so a
-- copied table does not yield a credential and no page or API can show one again. The hash
-- is its own column, not part of `doc`, because verification looks a token up by it and a
-- scan of a JSON document per request is the wrong cost for the one read every request
-- makes.
--
-- `revoked_at` and `last_used_at` are columns rather than fields of a document so the
-- per-row revoke and the rate-limited last-used stamp are single UPDATEs; rewriting a
-- whole row to record a timestamp would race with a concurrent revoke.
CREATE TABLE access_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sub TEXT NOT NULL,
  login TEXT NOT NULL,
  groups TEXT NOT NULL,
  scopes TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);

-- The verification path is `token_hash`, which the UNIQUE constraint already indexes.
-- This one answers the page: the tokens a person holds, newest first. It keys on `sub`
-- rather than `login` because the subject is the stable identity a session carries.
CREATE INDEX access_tokens_by_sub ON access_tokens (sub, created_at);
