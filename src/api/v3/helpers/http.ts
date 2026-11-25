import { TOKEN_SCOPES } from "../../../auth/scopes";
import { acceptedScopes } from "../scopes";

import { type ApiContext } from "./deps";

export function sendJson(c: ApiContext, value: unknown, status = 200): Response {
  const body = JSON.stringify(value);
  const tag = `"${new Bun.CryptoHasher("sha256").update(body).digest("hex").slice(0, 32)}"`;

  if (c.req.header("if-none-match") === tag) {
    return c.newResponse(null, 304, { ETag: tag });
  }

  return c.newResponse(body, status as never, {
    "content-type": "application/json; charset=utf-8",
    ETag: tag,
  });
}

export function apiError(
  c: ApiContext,
  status: number,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return c.newResponse(
    JSON.stringify({
      message,
      documentation_url: "https://docs.github.com/rest",
      ...extra,
    }),
    status as never,
    { "content-type": "application/json; charset=utf-8" },
  );
}

/**
 * The status for "the thing behind me did not answer".
 *
 * 502 belongs to the proxy that could not reach its upstream, which is exactly what
 * happens when Enroute is down: the request was fine, the forge was not. It is kept
 * distinct from 404 ("there is no such repository") and from 500 ("Korrekt could not
 * understand an answer it did receive"), because a page has to say which it is.
 */
export const UPSTREAM_UNAVAILABLE = 502;

export function upstreamUnavailable(
  c: ApiContext,
  message = "The Git backend could not be reached",
): Response {
  return apiError(c, UPSTREAM_UNAVAILABLE, message);
}

export function unauthorized(c: ApiContext): Response {
  c.header("WWW-Authenticate", 'Bearer realm="korrekt"');
  // No credential was presented, so this is the ceiling a token could carry rather than
  // a claim about this caller. `gh auth login` reads it to check `repo` and `read:org`;
  // an authenticated response reports the token's own list (0069).
  c.header("X-OAuth-Scopes", TOKEN_SCOPES.join(", "));
  // The scope this operation accepts, so a client can say which one is missing instead of
  // repeating the bare status. The header middleware never runs on this path — it returns
  // before `next()` — so the 401 would otherwise be the one answer with no hint.
  c.header("X-Accepted-OAuth-Scopes", acceptedScopes(c.req.method, c.req.path));
  return apiError(c, 401, "Requires authentication");
}

/**
 * A personal access token that is valid but too narrow for the operation (0069).
 *
 * This is deliberately distinct from the route's own `forbidden`: that one means the
 * account may not, this one means the credential may not while the account might. The
 * two headers tell `gh` which, and the body is GitHub's wording for a scope refusal.
 */
export function scopeDenied(c: ApiContext, required: string, scopes: readonly string[]): Response {
  c.header("X-OAuth-Scopes", scopes.join(", "));
  c.header("X-Accepted-OAuth-Scopes", required);
  return apiError(c, 403, "Resource not accessible by personal access token");
}

export function forbidden(c: ApiContext, message = "Forbidden", permission?: string): Response {
  return apiError(c, 403, message, permission === undefined ? {} : { permission });
}

export function notFound(c: ApiContext, message = "Not Found"): Response {
  return apiError(c, 404, message);
}

export function unprocessable(c: ApiContext, message: string): Response {
  return apiError(c, 422, message);
}
