/**
 * The OAuth scope vocabulary this installation understands (0069).
 *
 * Every name here gates at least one route. A scope that nothing checks is worse than an
 * absent one: it makes a token's page claim a restriction the server does not apply.
 * `gist` is deliberately missing because there is no gist route, and the org-write scopes
 * GitHub has (`admin:org`, `write:org`) are absent because this forge maps org writes onto
 * `repo` rather than pretending to offer a distinction it does not enforce.
 */
export const TOKEN_SCOPES = [
  /** Repository data: reads, writes, issues, pulls, search, and Git access. */
  "repo",
  /** Reading an organisation, its members and its teams. */
  "read:org",
  /** Repository and organisation webhooks. */
  "admin:repo_hook",
  /** Starting, cancelling and re-running a pipeline. */
  "workflow",
  /** Deleting a repository. */
  "delete_repo",
  /** The caller's own profile, emails, follows, stars and sessions. */
  "user",
] as const;

export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** What a token minted through the UI or the device flow carries. */
export const ACCESS_TOKEN_SCOPES: string[] = [...TOKEN_SCOPES];
