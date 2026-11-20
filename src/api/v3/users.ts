import type { Hono } from "hono";

import type { UserRecord } from "../../store/types";
import { groupJson, visibleGroup } from "./teams";

import {
  accessOf,
  apiError,
  apiUrl,
  iso,
  sendJson,
  userJson,
  viewerJson,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed;
}

export function registerUserRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/", (c) =>
    sendJson(c, {
      current_user_url: apiUrl(deps, "/user"),
      current_user_authorizations_html_url: `${deps.publicUrl}/settings/connections/applications{/client_id}`,
      authorizations_url: apiUrl(deps, "/authorizations"),
      code_search_url: apiUrl(deps, "/search/code?q={query}{&page,per_page,sort,order}"),
      commit_search_url: apiUrl(deps, "/search/commits?q={query}{&page,per_page,sort,order}"),
      emails_url: apiUrl(deps, "/user/emails"),
      emojis_url: apiUrl(deps, "/emojis"),
      events_url: apiUrl(deps, "/events"),
      feeds_url: apiUrl(deps, "/feeds"),
      followers_url: apiUrl(deps, "/user/followers"),
      following_url: apiUrl(deps, "/user/following{/target}"),
      gists_url: apiUrl(deps, "/gists{/gist_id}"),
      hub_url: apiUrl(deps, "/hub"),
      issue_search_url: apiUrl(deps, "/search/issues?q={query}{&page,per_page,sort,order}"),
      issues_url: apiUrl(deps, "/issues"),
      keys_url: apiUrl(deps, "/user/keys{/key_id}"),
      label_search_url: apiUrl(deps, "/search/labels?q={query}&repository_id={repository_id}{&page,per_page}"),
      notifications_url: apiUrl(deps, "/notifications"),
      organization_url: apiUrl(deps, "/orgs/{org}"),
      organization_repositories_url: apiUrl(deps, "/orgs/{org}/repos{?type,page,per_page,sort}"),
      organization_teams_url: apiUrl(deps, "/orgs/{org}/teams"),
      public_gists_url: apiUrl(deps, "/gists/public"),
      rate_limit_url: apiUrl(deps, "/rate_limit"),
      repository_url: apiUrl(deps, "/repos/{owner}/{repo}"),
      repository_search_url: apiUrl(deps, "/search/repositories?q={query}{&page,per_page,sort,order}"),
      current_user_repositories_url: apiUrl(deps, "/user/repos{?type,page,per_page,sort}"),
      starred_url: apiUrl(deps, "/user/starred{/owner}{/repo}"),
      starred_gists_url: apiUrl(deps, "/gists/starred"),
      topic_search_url: apiUrl(deps, "/search/topics?q={query}{&page,per_page}"),
      user_url: apiUrl(deps, "/users/{user}"),
      user_organizations_url: apiUrl(deps, "/user/orgs"),
      user_repositories_url: apiUrl(deps, "/users/{user}/repos{?type,page,per_page,sort}"),
      user_search_url: apiUrl(deps, "/search/users?q={query}{&page,per_page,sort,order}"),
    }),
  );

  api.get("/user", (c) => sendJson(c, viewerJson(deps, c.get("claims"))));

  // A Korrekt extension. GitHub's `PATCH /user` shape, minus the fields that belong to
  // the identity provider: a display name, a bio, a location, a website.
  api.patch("/user", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");

    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return apiError(c, 422, "A JSON body is required.");
    }

    const existing = deps.store.users.get(claims.login);
    const pick = (key: string, max: number) =>
      text(body[key], max) ?? existing?.[key as keyof UserRecord] as string | undefined;

    const record: UserRecord = {
      id: claims.login,
      version: (existing?.version ?? 0) + 1,
      login: claims.login,
      displayName: pick("displayName", 80),
      bio: pick("bio", 2000),
      location: pick("location", 120),
      website: pick("website", 200),
      pronouns: pick("pronouns", 40),
      updatedAt: deps.now(),
    };
    deps.store.users.put(record, existing?.version ?? 0);
    return sendJson(c, userJson(deps, claims.login, claims));
  });

  /**
   * Notification preferences (D37). Email is off until asked for; turning the master
   * switch off leaves the per-reason choices alone, so turning it back on restores them.
   */
  api.get("/user/notification-preferences", (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const record = deps.store.users.get(claims.login);
    return sendJson(c, {
      email_available: Boolean(deps.mailFrom),
      email: record?.notificationPrefs?.email ?? false,
      events: record?.notificationPrefs?.events ?? {},
      address: record?.email ?? null,
    });
  });

  api.put("/user/notification-preferences", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");

    const body = (await c.req.json().catch(() => undefined)) as
      | Record<string, unknown>
      | undefined;
    if (!body) return apiError(c, 422, "A JSON body is required.");

    const existing = deps.store.users.get(claims.login);
    const events: Record<string, boolean> = {};
    if (typeof body.events === "object" && body.events !== null) {
      for (const [reason, value] of Object.entries(body.events as Record<string, unknown>)) {
        if (typeof value === "boolean") events[reason] = value;
      }
    }

    const record: UserRecord = {
      ...(existing ?? { id: claims.login, version: 0, login: claims.login }),
      version: (existing?.version ?? 0) + 1,
      id: claims.login,
      login: claims.login,
      notificationPrefs: { email: body.email === true, events },
      updatedAt: deps.now(),
    };
    deps.store.users.put(record, existing?.version ?? 0);
    return sendJson(c, {
      email_available: Boolean(deps.mailFrom),
      email: record.notificationPrefs?.email ?? false,
      events,
      address: record.email ?? null,
    });
  });

  api.get("/user/emails", (c) => {
    const claims = c.get("claims");
    return sendJson(
      c,
      claims.email
        ? [
            {
              email: claims.email,
              primary: true,
              verified: true,
              visibility: "private",
            },
          ]
        : [],
    );
  });

  api.get("/users/:login", (c) => sendJson(c, userJson(deps, c.req.param("login"))));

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

  api.get("/rate_limit", (c) => {
    const reset = Math.floor(deps.now() / 3600) * 3600 + 3600;
    const core = {
      limit: 5000,
      remaining: 4999,
      reset,
      used: 1,
      resource: "core",
    };

    return sendJson(c, {
      resources: {
        core,
        search: { ...core, resource: "search" },
        graphql: { ...core, resource: "graphql" },
        integration_manifest: { ...core, resource: "integration_manifest" },
        source_import: { ...core, resource: "source_import" },
        code_scanning_upload: { ...core, resource: "code_scanning_upload" },
      },
      rate: core,
    });
  });

  api.get("/zen", (c) => c.text("Correct, then clever."));
  api.get("/feeds", (c) =>
    sendJson(c, {
      timeline_url: apiUrl(deps, "/feeds/timeline"),
      user_url: apiUrl(deps, "/feeds/user"),
      current_user_public_url: apiUrl(deps, "/feeds/current_user_public"),
      current_user_url: apiUrl(deps, "/feeds/current_user"),
      current_user_actor_url: apiUrl(deps, "/feeds/current_user_actor"),
      current_user_organization_url: "",
      current_user_organization_urls: [],
      security_advisories_url: "",
      repository_discussions_url: "",
      repository_discussions_category_url: "",
    }),
  );

  // A small, honest org surface: an owner exists while its group claim does.
  api.get("/orgs/:org", (c) => {
    const org = c.req.param("org");
    const claims = c.get("claims");
    if (!visibleGroup(deps, accessOf(c), org)) return c.json({ message: "Not Found" }, 404);

    return sendJson(c, groupJson(deps, org, deps.store.groups.get(org)));
  });
}
