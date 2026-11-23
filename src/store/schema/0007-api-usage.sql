-- 0007: the API budget counter (0069).
--
-- One row per (principal, resource). `principal` is a subject for an authenticated
-- caller and `ip:<address>` for an anonymous one, so two people never share a budget.
-- `window_start` is the fixed boundary the row was counted in; a request that sees a
-- new boundary resets `used` to 1 in the same statement that writes the row.
--
-- The counter is a store row rather than process memory because any replica answers
-- any request. The primary key is also the lock the conditional upsert takes: two
-- simultaneous requests cannot both read the same `used` and both be allowed past the
-- last slot.
CREATE TABLE api_usage (
  principal TEXT NOT NULL,
  resource TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  used INTEGER NOT NULL,
  PRIMARY KEY (principal, resource)
);

-- The upsert path needs only the primary key. This index answers the two queries that do
-- not: an operator asking what a resource has spent in a window, and a pruner deleting
-- every row whose window ended. Without it, either is a scan of every principal.
CREATE INDEX api_usage_by_window ON api_usage (resource, window_start);
