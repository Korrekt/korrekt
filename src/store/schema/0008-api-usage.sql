-- 0008: budgets are readable and prunable by window (0069).
--
-- The upsert path needs only the primary key. This index answers the two queries that do
-- not: an operator asking what a resource has spent in a window, and a pruner deleting
-- every row whose window ended. Without it, either is a scan of every principal.
CREATE INDEX api_usage_by_window ON api_usage (resource, window_start);
