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

/**
 * What every token minted before 0069 carried. Such a row was effectively unrestricted:
 * the list was displayed and nothing checked it. It is kept as a compatibility marker,
 * not as a grant, and this whole branch is deleted once no pre-0069 row exists.
 */
export const LEGACY_TOKEN_SCOPES = ["repo", "read:org", "read:user", "user:email"] as const;

const MODERN = new Set<string>(TOKEN_SCOPES);
/**
 * The two entries only the pre-0069 mint used. Their presence is what identifies an old
 * row: `["repo"]` is a list a person narrowed *after* 0069 and must stay narrow, even
 * though every one of its entries also appears in the legacy list.
 */
const LEGACY_ONLY = new Set<string>(LEGACY_TOKEN_SCOPES.filter((scope) => !MODERN.has(scope)));

/**
 * The scopes a verified token actually carries (0069).
 *
 * An empty list, or one that names a scope only the pre-0069 list had, predates
 * enforcement and receives the full vocabulary: those rows were minted to be
 * unrestricted, and refusing `/user`, hooks, CI control and repository deletion would
 * brick a token without warning. A list made only of modern names is enforced exactly as
 * stored, so `["repo"]` remains the narrow token it says it is.
 *
 * This must run at verification, not at the route: `X-OAuth-Scopes` reports the effective
 * set. A header that under-reports what the token can do is a lie for `gh`.
 */
export function effectiveTokenScopes(stored: readonly string[]): string[] {
  const legacy = stored.length === 0 || stored.some((scope) => LEGACY_ONLY.has(scope));
  return legacy ? [...TOKEN_SCOPES] : [...stored];
}
