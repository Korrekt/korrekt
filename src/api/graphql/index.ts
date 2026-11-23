import { Hono } from "hono";

import { ANONYMOUS_CLAIMS, authenticate } from "../../auth/authenticate";
import { accessFromClaims } from "../../policy/access";
import {
  apiError,
  runnerRefusal,
  scopeDenied,
  unauthorized,
  type ApiDeps,
  type ApiEnv,
} from "../v3/helpers";
import { acceptedScopes, scopesAllow } from "../v3/scopes";
import { enforceBudget } from "../rate-limit";
import { createMemoryApiUsageStore } from "../../store/api-usage";
import { TOKEN_SCOPES } from "../../auth/scopes";
import { createGraphQLSchema, executeGraphQL } from "./schema";
import { log } from "../../lib/logger";

const MAX_QUERY_BYTES = 100 * 1024;

/**
 * `/api/graphql`, and `/graphql` on the API host.
 *
 * GitHub returns a 200 with an `errors` array for a GraphQL failure; `gh`
 * reads that, so a transport-level 500 would hide the reason. Authentication
 * is the exception: without an actor there is no query to run.
 */
export function createGraphQLRouter(deps: ApiDeps): Hono<ApiEnv> {
  const schema = createGraphQLSchema();
  const router = new Hono<ApiEnv>();
  if (!deps.usage) deps.usage = createMemoryApiUsageStore();

  router.use("*", async (c, next) => {
    c.header("X-GitHub-Request-Id", crypto.randomUUID());
    await next();
    c.header("X-GitHub-Api-Version", "2022-11-28");
    const scopes = c.get("scopes");
    if (scopes) c.header("X-OAuth-Scopes", scopes.join(", "));
    else if (c.get("credential") === "machine") {
      c.header("X-OAuth-Scopes", TOKEN_SCOPES.join(", "));
    }
    // `gh` reads this to explain a refusal, and a GraphQL query is a repository operation
    // like any REST one: the same table answers both, so the two hosts cannot drift.
    c.header("X-Accepted-OAuth-Scopes", acceptedScopes(c.req.method, c.req.path));
  });

  router.use("*", async (c, next) => {
    if (!deps.tokenSecret && !deps.tokens) return apiError(c, 500, "Server Error");

    const result = await authenticate(c.req.raw.headers, {
      tokenSecret: deps.tokenSecret,
      now: deps.now(),
      isRevoked: deps.isRevoked,
      ...(deps.tokens ? { tokens: deps.tokens } : {}),
      session: deps.session,
    });

    if (!result.ok) {
      // GraphQL has no public read: a query needs an actor. The 401 still costs the
      // anonymous budget and carries real headers (0069).
      const refused = await enforceBudget(c, deps, {
        claims: ANONYMOUS_CLAIMS,
        authenticated: false,
        resource: "graphql",
      });
      if (refused) return refused;
      log.warn("GraphQL authentication refused", { reason: result.reason });
      return unauthorized(c);
    }

    c.set("claims", result.claims);
    c.set("credential", result.credential);
    if (result.scopes) c.set("scopes", result.scopes);

    const refused = await enforceBudget(c, deps, {
      claims: result.claims,
      authenticated: true,
      resource: "graphql",
    });
    if (refused) return refused;

    // The whole schema is the repository surface. A token that cannot read repositories
    // must not reach them by writing a query instead of a path.
    if (result.credential === "token") {
      const required = acceptedScopes(c.req.method, c.req.path);
      if (!scopesAllow(result.scopes ?? [], required)) {
        return scopeDenied(c, required, result.scopes ?? []);
      }
    }

    // A worker has no business speaking GraphQL: nothing it needs is here, and the surface
    // is the largest one in the API (D43).
    const runner = runnerRefusal(c);
    if (runner) return runner;
    await next();
  });

  router.post("/", async (c) => {
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).length > MAX_QUERY_BYTES) {
      return c.json({ errors: [{ message: "Query is too large." }] }, 200);
    }

    let body: {
      query?: unknown;
      variables?: unknown;
      operationName?: unknown;
    };

    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return c.json({ errors: [{ message: "Request body is not JSON." }] }, 200);
    }

    if (typeof body.query !== "string" || body.query.trim() === "") {
      return c.json({ errors: [{ message: "A query is required." }] }, 200);
    }

    const result = await executeGraphQL(
      schema,
      {
        query: body.query,
        ...(body.variables && typeof body.variables === "object"
          ? { variables: body.variables as Record<string, unknown> }
          : {}),
        ...(typeof body.operationName === "string" ? { operationName: body.operationName } : {}),
      },
      {
        deps,
        claims: c.get("claims"),
        access: (await c.get("access")) ?? (await accessFromClaims(deps.store, c.get("claims"))),
      },
    );

    return c.json(result);
  });

  return router;
}
