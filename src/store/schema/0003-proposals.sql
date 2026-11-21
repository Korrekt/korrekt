-- 0003: proposal branches (0049–0057), the replacement for forks.
--
-- One row per `refs/heads/pr/<owner>/<name>`. The branch name is the key because it is
-- what the quota counts and what expiry deletes, and a proposal without a pull request
-- still has to be bookkept: the 1:1 mapping (0054) says the two are made and closed
-- together, not that a failure in one may lose the other.
--
-- The per-repository switch (0051) is not here: it rides on the repository record as
-- `acceptOutsideContributions`, where `repo.edit` already lives, and an absent value
-- means on (0052), so a repository written before this migration keeps working. The
-- per-account cap and the idle window are constants (0053), not settings.
--
-- `pull_number` is the draft a first push opened. It is nullable so a row can exist for a
-- branch whose draft could not be created (Enroute unreachable, no base tip): the branch
-- still counts against the quota and still expires, and a maintainer can open the pull
-- request by hand.

CREATE TABLE proposals (
  repo TEXT NOT NULL,
  -- Full refname, `refs/heads/pr/<owner>/<name>`.
  branch TEXT NOT NULL,
  -- The owner segment of `branch`, fixed at creation and never rewritten (0050).
  owner TEXT NOT NULL,
  pull_number INTEGER,
  created_at INTEGER NOT NULL,
  -- The last push that moved the branch; reset by any push, which is what expiry reads.
  last_push_at INTEGER NOT NULL,
  closed_at INTEGER,
  PRIMARY KEY (repo, branch)
);

-- The quota: open proposals one owner holds in one repository (0053).
CREATE INDEX proposals_by_owner ON proposals (repo, owner, closed_at);

-- Expiry: the oldest push that nobody has moved (0053).
CREATE INDEX proposals_by_idle ON proposals (last_push_at);

-- The pull request this branch became, for the close and merge paths that start from a
-- number rather than a branch.
CREATE INDEX proposals_by_pull ON proposals (repo, pull_number);
