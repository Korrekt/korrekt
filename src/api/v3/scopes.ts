/**
 * The OAuth scope an API operation accepts, for `X-Accepted-OAuth-Scopes`.
 *
 * `gh` uses this header to explain a refusal ("this API operation needs the X scope"), so
 * an empty value everywhere means its hint never fires. The answer is the coarsest scope
 * that would let the caller through this installation: everything about a repository is
 * `repo`, and only the handful of endpoints about the caller or the server itself accept
 * no scope at all.
 */
export function acceptedScopes(method: string, path: string): string {
  // The same router is mounted under `/api/v3` and served unprefixed on the API host.
  const route = (path.replace(/^\/api\/v3(?=\/|$)/, "").replace(/\/+$/, "") || "/").toLowerCase();

  // Nothing here needs a scope: the caller's own identity, the server's identity, and the
  // liveness answers GitHub gives away unauthenticated.
  if (route === "/meta" || route === "/zen" || route === "/rate_limit" || route === "/user") {
    return "";
  }

  // Reading notifications is about the caller's own inbox. Changing one is a repository's
  // state, and that needs `repo` like every other write.
  if (route === "/notifications" && (method === "GET" || method === "HEAD")) return "";

  return "repo";
}
