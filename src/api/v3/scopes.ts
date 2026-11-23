/**
 * The scope an API operation requires, for enforcement and for
 * `X-Accepted-OAuth-Scopes` (0069).
 *
 * One table answers both questions on purpose. A separate "what does this accept" list
 * and "what does this enforce" list drift, and the drift is silent: `gh` explains a
 * refusal with a scope that would not have helped. Every route family this installation
 * serves therefore has exactly one answer, and an unlisted path is a repository route,
 * which is what it would have to be.
 *
 * A token is a ceiling under the account, never a grant: the route still resolves the
 * caller's access. A session cookie is the account and is not checked here at all.
 */
export function acceptedScopes(method: string, path: string): string {
  // The same router is mounted under `/api/v3` and served unprefixed on the API host.
  const route = (path.replace(/^\/api\/v3(?=\/|$)/, "").replace(/\/+$/, "") || "/").toLowerCase();
  const read = method === "GET" || method === "HEAD" || method === "OPTIONS";

  // GitHub returns no scope for these, and neither does anything here: the server's
  // identity, the caller's liveness answers, and the public repository list. Search is
  // below, because a private result needs `repo` like any other repository read.
  if (
    route === "/" ||
    route === "/meta" ||
    route === "/zen" ||
    route === "/feeds" ||
    route === "/rate_limit" ||
    route === "/repositories"
  ) {
    return "";
  }

  // GraphQL is the repository surface with a different syntax. A token that may not read
  // repositories must not reach it by asking in a query instead of a path.
  if (route === "/graphql" || route === "/api/graphql") return "repo";

  // A public profile, its follows and its public repositories need no scope. The route
  // filters by `canRead`, so a private repository stays invisible.
  if (route.startsWith("/users/")) return "";

  // The caller's inbox is about the caller. Reading it needs no repository scope; changing
  // a thread's read state is a write and carries the repository scope every write does.
  if (route === "/notifications" || route.startsWith("/notifications/")) {
    return read ? "" : "repo";
  }

  // Organisation administration has no scope in this vocabulary. `repo` is the coarsest
  // token scope an operator's token carries, and it keeps a token minted for code from
  // administering the instance. The route's own administrator check still applies.
  if (route === "/admin" || route.startsWith("/admin/")) return "repo";

  if (route === "/user/orgs") return "read:org";
  if (route === "/user/repos") return "repo";
  if (route === "/user" || route.startsWith("/user/")) return "user";

  if (route.startsWith("/orgs/")) {
    // GitHub has a separate `admin:org_hook`; this vocabulary does not, and pretending it
    // does would leave org hooks either ungated or gated by a name no client sends.
    if (/\/hooks(?:\/|$)/.test(route)) return "admin:repo_hook";
    return read ? "read:org" : "repo";
  }

  if (route.startsWith("/repos/")) {
    if (/\/hooks(?:\/|$)/.test(route)) return "admin:repo_hook";
    // Only the repository itself: deleting a hook or a branch is not deleting a repository.
    if (method === "DELETE" && /^\/repos\/[^/]+\/[^/]+$/.test(route)) return "delete_repo";
    // Reads of a workflow are repository reads; changing what runs needs `workflow`, which
    // is the scope GitHub requires for a dispatch.
    if (!read && /\/actions(?:\/|$)/.test(route)) return "workflow";
    return "repo";
  }

  if (route === "/search" || route.startsWith("/search/")) return "repo";

  return "repo";
}

/** Whether a token's scope list permits an operation. An empty requirement permits any token. */
export function scopesAllow(scopes: readonly string[], required: string): boolean {
  return required === "" || scopes.includes(required);
}
