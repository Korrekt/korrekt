/**
 * The API budget, as a request sees it (0069).
 *
 * The counter is a store row (see `src/store/api-usage.ts`) keyed by principal and
 * resource. This module only chooses the budget, names the principal, and turns the
 * answer into headers and a 429. A budget that cannot be read is a 500, not a free pass:
 * failing open would make the store's availability the limit.
 */

import type { TokenClaims } from "../enroute/hooks/token";
import { clientIp } from "../lib/audit";
import { log } from "../lib/logger";
import type { UsageWindow } from "../store/types";
import { apiError, type ApiContext, type ApiDeps } from "./v3/helpers";

export type RateResource = "core" | "search" | "graphql";

export interface RateBudget {
  limit: number;
  windowSeconds: number;
}

/**
 * 5,000 an hour for a person or a token, 60 an hour for nobody in particular, and a
 * search bucket of 30 a minute because one search is more expensive than one read. GraphQL
 * has its own hourly bucket but the same numbers, so asking in a query cannot borrow the
 * REST budget.
 */
export function budgetFor(authenticated: boolean, resource: RateResource): RateBudget {
  if (resource === "search") return { limit: 30, windowSeconds: 60 };
  return authenticated
    ? { limit: 5_000, windowSeconds: 3_600 }
    : { limit: 60, windowSeconds: 3_600 };
}

export function rateResourceOf(path: string): RateResource {
  const route = (path.replace(/^\/api\/v3(?=\/|$)/, "").replace(/\/+$/, "") || "/").toLowerCase();
  if (route === "/graphql" || route === "/api/graphql") return "graphql";
  if (route === "/search" || route.startsWith("/search/")) return "search";
  return "core";
}

/**
 * A subject for a person, and the client's address for an anonymous caller. The address
 * comes from the proxy, which is trusted only to forward it; a missing one shares a
 * single `unknown` budget rather than everyone getting a fresh one.
 */
export function ratePrincipalOf(
  claims: TokenClaims,
  headers: { get(name: string): string | null | undefined },
): string {
  if (claims.login === "" && claims.sub === "anonymous") {
    return `ip:${clientIp({ get: (name) => headers.get(name) ?? undefined }) ?? "unknown"}`;
  }
  return `sub:${claims.sub}`;
}

export function setRateHeaders(c: ApiContext, window: UsageWindow, resource: RateResource): void {
  c.header("X-RateLimit-Limit", String(window.limit));
  c.header("X-RateLimit-Remaining", String(window.remaining));
  c.header("X-RateLimit-Used", String(window.used));
  c.header("X-RateLimit-Reset", String(window.reset));
  c.header("X-RateLimit-Resource", resource);
}

/**
 * The refusal `gh` understands. `Retry-After` is seconds, not the absolute reset: a
 * client that adjusted for clock skew would otherwise wait the wrong length of time.
 */
export function rateLimited(c: ApiContext, window: UsageWindow, now: number): Response {
  c.header("Retry-After", String(Math.max(1, window.reset - now)));
  return apiError(c, 429, "API rate limit exceeded");
}

export interface ChargeInput {
  claims: TokenClaims;
  authenticated: boolean;
  resource: RateResource;
}

/**
 * Spends one request from the caller's budget and writes the headers every response
 * carries. Returns the refusal when the budget is spent, otherwise undefined.
 */
export async function enforceBudget(
  c: ApiContext,
  deps: ApiDeps,
  input: ChargeInput,
): Promise<Response | undefined> {
  const usage = deps.usage;
  if (!usage) {
    // `createApiV3` resolves a process-local store before this point; landing here means
    // a caller assembled the router by hand, and allowing the request would be a silent
    // hole. Fail closed with a legible 500.
    log.error("no API usage store configured; refusing every API request");
    return apiError(c, 500, "Server Error");
  }

  const budget = budgetFor(input.authenticated, input.resource);
  const now = deps.now();
  try {
    const window = await usage.charge({
      principal: ratePrincipalOf(input.claims, c.req.raw.headers),
      resource: input.resource,
      limit: budget.limit,
      windowSeconds: budget.windowSeconds,
      now,
    });
    setRateHeaders(c, window, input.resource);
    if (!window.allowed) return rateLimited(c, window, now);
    return undefined;
  } catch (error) {
    // "I cannot check" is a 500, never a spend the caller did not make and never a pass.
    log.error("API usage store failed", { error });
    return apiError(c, 500, "Server Error");
  }
}

/**
 * Every budget the caller has, without spending any of them. `/rate_limit` itself has
 * already been charged against `core`, so the numbers it reports match the headers on the
 * same response rather than describing the request before it.
 */
export async function usageSnapshot(
  deps: ApiDeps,
  input: { claims: TokenClaims; authenticated: boolean; headers: Headers },
): Promise<Record<RateResource, UsageWindow>> {
  const usage = deps.usage;
  if (!usage) throw new Error("no API usage store configured");
  const principal = ratePrincipalOf(input.claims, input.headers);
  const now = deps.now();
  const read = async (resource: RateResource): Promise<UsageWindow> => {
    const budget = budgetFor(input.authenticated, resource);
    return usage.peek({
      principal,
      resource,
      limit: budget.limit,
      windowSeconds: budget.windowSeconds,
      now,
    });
  };
  return {
    core: await read("core"),
    search: await read("search"),
    graphql: await read("graphql"),
  };
}
