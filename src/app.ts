import { Hono } from "hono";
import { routePath } from "hono/route";

import { createApiV3 } from "./api/v3";
import type { ApiDeps } from "./api/v3/helpers";
import { createGraphQLRouter } from "./api/graphql";
import type { OidcService } from "./auth/oidc";
import type { SessionService } from "./auth/session";
import type { WebhookDispatcher } from "./webhooks/deliver";
import { createWeb } from "./web";
import { liveReloadRoute } from "./web/reload";
import { metrics } from "./lib/metrics";
import type { AuthorizeDeps } from "./enroute/hooks/authorize";
import { decodeHookRequest } from "./enroute/hooks/codec";
import { dispatchHook, type PolicyDeps } from "./enroute/hooks/dispatch";
import { verifyHookSignature } from "./enroute/hooks/signature";
import { log } from "./lib/logger";
import { pushPayload } from "./webhooks/payloads";

export interface AppOptions {
  /** Names this replica in `/healthz`, when the deployment has more than one. */
  instance?: string;
  /** Exactly the `hooks.endpoint_url` Enroute is configured with. */
  hooksUrl: string;
  /** Returns the deployment public key, or undefined while it is unavailable. */
  getHookPublicKey: () => string | undefined | Promise<string | undefined>;
  /** Current time in Unix seconds. Injected so tests need no clock control. */
  now?: () => number;
  /** Authorisation policy inputs: the token secret, and repository existence. */
  authorize: AuthorizeDeps;
  /** Branch protection and post-receive messages. */
  policy?: PolicyDeps;
  /**
   * A fingerprint of the code being served, read at the moment it is asked for. Printed on
   * every page and in `/healthz`, so a stale tab or a stale container is a comparison
   * rather than an argument.
   */
  build?: () => string;
  /**
   * Development only: serve `/dev/build` so an open tab reloads itself when the build stamp
   * changes (0066, 0109). Off unless `KORREKT_LIVE_RELOAD=1`.
   */
  liveReload?: boolean;
  /** Readiness details for `/readyz`; absent means liveness only. */
  readiness?: () => { ready: boolean; details?: Record<string, unknown> };
  /** Repository webhook fan-out. Absent in hook-only tests. */
  webhooks?: WebhookDispatcher;
  /**
   * Called after a ref moves, to start a pipeline. Best effort by contract: the push has
   * already happened (see src/ci/trigger/).
   */
  onPush?: (input: { repoKey: string; ref: string; after?: string }) => void;
  /** REST tier 1. Absent in hook-only tests. */
  api?: {
    deps: ApiDeps;
    apiHost: string;
    publicUrl: string;
  };
  /** Server-rendered UI. Absent in hook-only and API-only tests. */
  web?: {
    deps: ApiDeps;
    session: SessionService;
    sessionSecret: string | undefined;
    oidc?: OidcService;
    tokenSecret: string | undefined;
    publicUrl: string;
    now: () => number;
  };
}

export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  /** Liveness probe. Deliberately not under /api. */
  const build = () => options.build?.() ?? "";

  if (options.liveReload) {
    app.get("/dev/build", liveReloadRoute(build));
  }

  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      service: "korrekt",
      ...(options.instance ? { instance: options.instance } : {}),
      ...(build() ? { build: build() } : {}),
    }),
  );

  app.get("/readyz", (c) => {
    const status = options.readiness?.() ?? { ready: true };
    return c.json(status, status.ready ? 200 : 503);
  });

  app.get("/metrics", (c) =>
    c.text(metrics.render(), 200, {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
    }),
  );

  app.use("*", async (c, next) => {
    const started = performance.now();
    await next();
    // Hono 5 dropped `req.routePath`. The helper defaults to this middleware's own `*`
    // route, so name the last matched one: the route that actually answered.
    const route = routePath(c, -1) || c.req.path;
    metrics.increment("korrekt_http_requests_total", {
      method: c.req.method,
      status: String(c.res.status),
      route,
    });
    metrics.observe("korrekt_http_request_duration_ms", performance.now() - started, {
      route,
    });
  });

  /**
   * Enroute hook endpoint (D12).
   *
   * One route for all four calls: the protobuf body selects the call, not the
   * URL, so a call added to the contract later asks us to mount nothing new.
   *
   * The body is read exactly once, as bytes, and those same bytes are used for
   * the digest check and (later) the decode. Parsing it as JSON or re-encoding
   * it would break the signature on every call.
   *
   * Everything here fails closed, and a failure takes the whole Git request
   * with it, which is why hooks stay disabled until this is right.
   */
  app.post("/api/enroute/hooks", async (c) => {
    const body = new Uint8Array(await c.req.arrayBuffer());

    const publicKeyPem = await options.getHookPublicKey();
    if (!publicKeyPem) {
      // Distinct from 401 on purpose: "I cannot check" is not "you are lying".
      log.error("hook signing key unavailable; refusing the call");
      return c.text("hook signing key not configured\n", 500);
    }

    const result = await verifyHookSignature({
      endpointUrl: options.hooksUrl,
      headers: c.req.raw.headers,
      body,
      publicKeyPem,
      now: now(),
    });

    if (!result.ok) {
      log.warn("hook signature rejected", { reason: result.reason });
      return c.text("invalid hook signature\n", 401);
    }

    // The body selects the call, not the URL. A body that decodes to nothing
    // becomes an empty answer, which Enroute reads as "not implemented".
    const call = decodeHookRequest(body);

    // A repository question cannot be answered from a registry that has never
    // loaded. Fail closed rather than call every existing repository missing.
    if (
      call.kind === "authorize" &&
      options.authorize.registryReady &&
      !options.authorize.registryReady()
    ) {
      log.error("repository registry unavailable; refusing the hook call");
      return c.text("repository registry unavailable\n", 500);
    }

    const answer = await dispatchHook(call, {
      authorize: options.authorize,
      now: now(),
      ...(options.policy ? { policy: options.policy } : {}),
    });

    if (call.kind === "post_receive" && options.onPush) {
      for (const command of call.commands) {
        if (!command.refname.startsWith("refs/heads/")) continue;
        options.onPush({
          repoKey: call.repoKey,
          ref: command.refname,
          after: command.newObjectId,
        });
      }
    }

    if (call.kind === "post_receive" && options.webhooks) {
      const publicUrl = options.policy?.publicUrl ?? options.api?.publicUrl ?? "";
      for (const command of call.commands) {
        const before = command.oldObjectId ?? "0".repeat(40);
        const after = command.newObjectId ?? "0".repeat(40);
        options.webhooks.emit({
          repo: call.repoKey,
          event: "push",
          actor: {
            sub: `enroute:${call.actor}`,
            login: call.actor,
          },
          // A hook body carries no commit objects, so the list is empty; a client that
          // needs them fetches the commit, exactly as it does against GitHub.
          data: pushPayload({
            ref: command.refname,
            before,
            after,
            created: command.oldObjectId === undefined && command.newObjectId !== undefined,
            deleted: command.newObjectId === undefined,
            forced: command.force,
            compare: `${publicUrl}/${call.repoKey}/compare/${before}...${after}`,
            commits: [],
            pusher: { name: call.actor, email: "" },
          }),
        });
      }
    }

    return new Response(answer, {
      status: 200,
      headers: { "content-type": "application/x-protobuf" },
    });
  });

  if (options.api) {
    const api = createApiV3(options.api.deps);
    const graphql = createGraphQLRouter(options.api.deps);
    app.route("/api/v3", api);
    app.route("/api/graphql", graphql);
    app.route("/graphql", graphql);

    // `gh` on `github.localhost` uses `api.github.localhost/` as its REST base,
    // not `/api/v3/`. When the API host is a distinct hostname, delegate its
    // non-API paths to the same router. A production hostname is one host, so
    // there `/api/v3` is the only spelling and no delegation is needed.
    const publicHost = new URL(options.api.publicUrl).hostname.toLowerCase();
    const apiHost = options.api.apiHost.toLowerCase();

    if (apiHost !== publicHost) {
      app.use("*", async (c, next) => {
        const host = (c.req.header("host") ?? "").split(":")[0]?.toLowerCase();
        if (host !== apiHost) return next();

        const path = c.req.path;
        if (path === "/healthz" || path.startsWith("/api/") || path === "/graphql") {
          return next();
        }

        const url = new URL(c.req.url);
        // `api.fetch` is the router itself, not the mount, so it expects the
        // unprefixed path. Hono strips `/api/v3` only when routing into it.
        url.pathname = path;

        const init: RequestInit & { duplex?: "half" } = {
          method: c.req.method,
          headers: c.req.raw.headers,
        };
        if (c.req.method !== "GET" && c.req.method !== "HEAD") {
          init.body = c.req.raw.body;
          init.duplex = "half";
        }

        return api.fetch(new Request(url.toString(), init));
      });
    }
  }

  if (options.web) {
    const web = createWeb({
      ...options.web,
      api: createApiV3(options.web.deps),
      // The renderer reads this per request, so an open tab compares itself with the tree
      // being served rather than with the one the process booted from.
      build,
      ...(options.liveReload ? { liveReload: true } : {}),
    });
    app.route("/", web);
    /**
     * `route()` copies a sub-application's routes but not its `notFound` handler. Without
     * this, an unmatched page — or a route that answers `c.notFound()` — gets Hono's bare
     * `text/plain` 404 with no shell, no theme and no way home. Page requests are handed
     * to the web app, whose own `notFound` renders the shell.
     *
     * The API keeps its own answer shape: a client asking for `/api/v3/...`, for
     * `/graphql`, or for anything on the API host is not asking for a page, and an HTML
     * error would be worse than the bare one it got before.
     */
    app.notFound((c) => {
      const host = (c.req.header("host") ?? "").split(":")[0]?.toLowerCase();
      const apiHost = options.api?.apiHost.toLowerCase();
      const path = c.req.path;
      if (host === apiHost || path.startsWith("/api/") || path === "/graphql") {
        return c.text("404 Not Found", 404);
      }
      return web.fetch(c.req.raw);
    });
  }

  return app;
}
