/**
 * The shape of `GET /admin/overview`. The console is the one page that reads every
 * collection at once, so its report is one document rather than five round trips.
 */
export interface AdminOverview {
  version: string;
  application: { uptime_seconds: number; started_at: string; bun: string; pid: number };
  store: {
    data_dir: string;
    corruption: string | null;
    bytes: number;
    /** Largest first, in the order the API returns them. */
    records: Array<{ name: string; count: number; bytes: number }>;
  };
  registry: {
    ready: boolean;
    repositories: number;
    error: string | null;
    missing_from_git: string[];
    missing_from_store: string[];
  };
  enroute: {
    endpoint: string;
    reachable: boolean;
    latency_ms: number | null;
    error: string | null;
  };
  counts: {
    users: number;
    groups: number;
    teams: number;
    repositories: number;
    issues: number;
    pulls: number;
    runs: { total: number; queued: number; running: number; failed: number };
    jobs: { total: number; queued: number; running: number; failed: number };
    notifications: number;
    webhooks: number;
    revocations: number;
    sessions: number;
    artifacts: { count: number; bytes: number };
    audit: number;
  };
  queue: {
    queued: number;
    running: number;
    stalled: number;
    oldest_queued_at: string | number | null;
    /** `owner/name#number`, or null when nothing is waiting for a worker. */
    oldest_queued_run: string | null;
  };
}

export interface AdminUser {
  login: string;
  name: string | null;
  /** How many addresses the account has; the addresses themselves are not published here. */
  emails: number;
  primary_email: string | null;
  verified: boolean;
  groups: string[];
  teams: string[];
  repositories: number;
  sessions: number;
  /** Null when nothing this login did carried a timestamp. */
  created_at: string | null;
  url: string;
}

export interface AdminUsers {
  total_count: number;
  users: AdminUser[];
}

export interface AdminGroup {
  key: string;
  name: string;
  description: string;
  /** `idp` or `korrekt` — the same answer the access policy uses (D36). */
  membership_source: string;
  members: number;
  admins: number;
  teams: number;
  repositories: number;
  url: string;
}

export interface AdminGroups {
  total_count: number;
  groups: AdminGroup[];
}

export interface AdminRepository {
  key: string;
  description: string;
  visibility?: string | null;
  private: boolean;
  archived: boolean;
  default_branch: string;
  /** Epoch seconds, like every timestamp the store writes. */
  created_at: string | number;
  updated_at: string | number;
  created_by: string;
  url: string;
  /** Whether Git has the repository, and whether the store has a record of it. */
  git_present: boolean;
  store_present: boolean;
}

export interface AdminRevocation {
  jti: string;
  sub: string;
  exp: number;
  revoked_at: number;
  reason: string | null;
}
