import type { Hono } from "hono";

import type { UsageWindow } from "../../../store/types";
import { usageSnapshot } from "../../rate-limit";
import { groupJson, visibleGroup } from "../teams";
import { accessOf, apiError, sendJson, userJson, type ApiDeps, type ApiEnv } from "../helpers";
import { knownAccount } from "./shared";

export function registerDiscoveryRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/users/:login", async (c) => {
    const login = c.req.param("login");
    if (!(await knownAccount(deps, login, c.get("claims").login))) {
      return apiError(c, 404, "Not Found");
    }
    return sendJson(c, await userJson(deps, login));
  });

  /**
   * `gh status` loads the caller's activity feed before it composes its sections, and a 404
   * there fails the whole command — the version of it the roadmap was written against did
   * not ask. Korrekt keeps no feed: audit records are administrative, not a timeline, and a
   * timeline invented from them would claim events nobody performed. So the answer is an
   * empty page, which is a feed with nothing in it rather than a broken endpoint.
   */
  for (const path of ["/users/:login/events", "/users/:login/received_events"]) {
    api.get(path, (c) => sendJson(c, []));
  }

  api.get("/meta", (c) =>
    sendJson(c, {
      verifiable_password_authentication: false,
      ssh_key_fingerprints: {
        SHA256_RSA: "",
        SHA256_DSA: "",
        SHA256_ECDSA: "",
        SHA256_ED25519: "",
      },
      ssh_keys: [],
      hooks: [],
      web: [],
      api: [],
      git: [],
      packages: [],
      pages: [],
      importer: [],
      actions: [],
      dependabot: [],
      installed_version: deps.ghesVersion,
    }),
  );

  api.get("/rate_limit", async (c) => {
    // The counters this caller actually has, not a constant. The current request has
    // already been charged to `core`, so `used` here agrees with the `X-RateLimit-Used`
    // header on the same response (0069).
    const authenticated = c.get("credential") !== "anonymous";
    const windows = await usageSnapshot(deps, {
      claims: c.get("claims"),
      authenticated,
      headers: c.req.raw.headers,
    });
    const json = (window: UsageWindow, resource: string) => ({
      limit: window.limit,
      used: window.used,
      remaining: window.remaining,
      reset: window.reset,
      resource,
    });

    return sendJson(c, {
      resources: {
        core: json(windows.core, "core"),
        search: json(windows.search, "search"),
        graphql: json(windows.graphql, "graphql"),
        // GitHub's shape has these three buckets. This installation has no separate
        // counter for them, so they are answered from `core` rather than dropped: a
        // client that reads the key should not see it disappear.
        integration_manifest: json(windows.core, "integration_manifest"),
        source_import: json(windows.core, "source_import"),
        code_scanning_upload: json(windows.core, "code_scanning_upload"),
      },
      rate: json(windows.core, "core"),
    });
  });

  api.get("/zen", (c) => c.text("Correct, then clever."));

  // A small, honest org surface: an owner exists while its group claim does.
  api.get("/orgs/:org", async (c) => {
    const org = c.req.param("org");
    const claims = c.get("claims");
    if (!(await visibleGroup(deps, await accessOf(c), org)))
      return c.json({ message: "Not Found" }, 404);

    return sendJson(c, groupJson(deps, org, await deps.store.groups.get(org)));
  });
}
