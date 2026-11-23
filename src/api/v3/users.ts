import type { Hono } from "hono";

import type { UsageWindow, UserRecord } from "../../store/types";
import { usageSnapshot } from "../rate-limit";
import { groupJson, visibleGroup } from "./teams";

import {
  accessOf,
  apiError,
  apiUrl,
  iso,
  ownerOf,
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

function emailList(
  record: UserRecord | undefined,
  idpEmail: string | undefined,
): Array<Record<string, unknown>> {
  const entries = (record?.emails ?? []).map((entry) => ({
    email: entry.address,
    primary: entry.primary,
    verified: entry.verified,
    visibility: entry.visibility,
    // The token is deliberately not exposed here; the verification page carries it.
  }));

  // The address the IdP asserted counts as verified, and is the implicit primary until an
  // account adds one of its own.
  if (idpEmail && !entries.some((entry) => entry.email === idpEmail.toLowerCase())) {
    entries.unshift({
      email: idpEmail,
      primary: entries.every((entry) => !entry.primary),
      verified: true,
      visibility: "private",
    });
  }

  return entries;
}

/**
 * Whether a login names somebody this deployment knows.
 *
 * `userJson` can describe any handle, which is right for an author row inside a record
 * but wrong for `/users/:login`: synthesising a profile for every typed string turned a
 * typo into a person with a face and "0 repositories". A login is known when it has an
 * account record, owns or created a repository, appears in a group or team roster, has a
 * session, or is the caller. Nothing here decides access — the policy does that (D5);
 * this only answers "is there a person at this address".
 */
async function knownAccount(
  deps: ApiDeps,
  login: string,
  caller: string | undefined,
): Promise<boolean> {
  const wanted = login.toLowerCase();
  if (caller && caller.toLowerCase() === wanted) return true;
  if (await deps.store.users.get(login)) return true;

  for (const meta of await deps.store.repositories.list()) {
    if (
      ownerOf(meta.key).toLowerCase() === wanted ||
      meta.createdBy.login.toLowerCase() === wanted
    ) {
      return true;
    }
  }
  for (const group of await deps.store.groups.list()) {
    if (
      group.key.toLowerCase() === wanted ||
      (group.members ?? []).some((member) => member.toLowerCase() === wanted) ||
      (group.admins ?? []).some((admin) => admin.toLowerCase() === wanted)
    ) {
      return true;
    }
  }
  for (const team of await deps.store.teams.list()) {
    if (
      team.group.toLowerCase() === wanted ||
      team.members.some((member) => member.toLowerCase() === wanted) ||
      team.maintainers.some((maintainer) => maintainer.toLowerCase() === wanted)
    ) {
      return true;
    }
  }
  for (const session of await deps.store.sessions.list()) {
    if (session.login.toLowerCase() === wanted) return true;
  }
  for (const edge of await deps.store.follows.list()) {
    if (edge.follower.toLowerCase() === wanted || edge.followee.toLowerCase() === wanted) {
      return true;
    }
  }
  return false;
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
      label_search_url: apiUrl(
        deps,
        "/search/labels?q={query}&repository_id={repository_id}{&page,per_page}",
      ),
      notifications_url: apiUrl(deps, "/notifications"),
      organization_url: apiUrl(deps, "/orgs/{org}"),
      organization_repositories_url: apiUrl(deps, "/orgs/{org}/repos{?type,page,per_page,sort}"),
      organization_teams_url: apiUrl(deps, "/orgs/{org}/teams"),
      public_gists_url: apiUrl(deps, "/gists/public"),
      rate_limit_url: apiUrl(deps, "/rate_limit"),
      repository_url: apiUrl(deps, "/repos/{owner}/{repo}"),
      repository_search_url: apiUrl(
        deps,
        "/search/repositories?q={query}{&page,per_page,sort,order}",
      ),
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

  api.get("/user", async (c) => sendJson(c, await viewerJson(deps, c.get("claims"))));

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

    const existing = await deps.store.users.get(claims.login);
    const pick = (key: string, max: number) =>
      text(body[key], max) ?? (existing?.[key as keyof UserRecord] as string | undefined);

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
    await deps.store.users.put(record, existing?.version ?? 0);
    return sendJson(c, await userJson(deps, claims.login, claims));
  });

  /**
   * Notification preferences (D37). Email is off until asked for; turning the master
   * switch off leaves the per-reason choices alone, so turning it back on restores them.
   */
  api.get("/user/notification-preferences", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const record = await deps.store.users.get(claims.login);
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

    const body = (await c.req.json().catch(() => undefined)) as Record<string, unknown> | undefined;
    if (!body) return apiError(c, 422, "A JSON body is required.");

    const existing = await deps.store.users.get(claims.login);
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
    await deps.store.users.put(record, existing?.version ?? 0);
    return sendJson(c, {
      email_available: Boolean(deps.mailFrom),
      email: record.notificationPrefs?.email ?? false,
      events,
      address: record.email ?? null,
    });
  });

  /**
   * Addresses beyond the one the IdP sent (D3's profile depth). The primary verified one
   * is what notifications go to; adding an address mints a token that the verification
   * page consumes, so an address nobody proved they own is never used.
   */
  api.get("/user/emails", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const record = await deps.store.users.get(claims.login);
    return sendJson(c, emailList(record, claims.email));
  });

  api.post("/user/emails", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");

    const body = (await c.req.json().catch(() => undefined)) as { email?: unknown } | undefined;
    const address = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) {
      return apiError(c, 422, "That is not an email address.");
    }

    const existing = await deps.store.users.get(claims.login);
    const emails = [...(existing?.emails ?? [])];
    if (emails.some((entry) => entry.address === address)) {
      return apiError(c, 422, "That address is already on this account.");
    }
    if (emails.length >= 10) {
      return apiError(c, 422, "An account can hold 10 addresses.");
    }

    emails.push({
      address,
      primary: emails.length === 0 && !existing?.email,
      verified: false,
      visibility: "private",
      token: crypto.randomUUID(),
      addedAt: deps.now(),
    });

    await deps.store.users.put(
      {
        ...(existing ?? { id: claims.login, version: 0, login: claims.login, updatedAt: 0 }),
        id: claims.login,
        login: claims.login,
        emails,
        version: (existing?.version ?? 0) + 1,
        updatedAt: deps.now(),
      },
      existing?.version ?? 0,
    );

    return sendJson(c, emailList(await deps.store.users.get(claims.login), claims.email), 201);
  });

  api.patch("/user/emails", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const body = (await c.req.json().catch(() => undefined)) as
      { email?: unknown; primary?: unknown; visibility?: unknown } | undefined;
    const address = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!address) return apiError(c, 422, "email is required.");

    const existing = await deps.store.users.get(claims.login);
    const emails = (existing?.emails ?? []).map((entry) => ({ ...entry }));
    const target = emails.find((entry) => entry.address === address);
    if (!target) return apiError(c, 404, "Not Found");

    if (body?.primary === true) {
      // A primary address has to be a proven one, or notifications go nowhere.
      if (!target.verified) {
        return apiError(c, 422, "Verify the address before making it primary.");
      }
      for (const entry of emails) entry.primary = entry.address === address;
    }
    if (body?.visibility === "public" || body?.visibility === "private") {
      target.visibility = body.visibility;
    }

    await deps.store.users.put(
      { ...existing!, emails, version: (existing?.version ?? 0) + 1, updatedAt: deps.now() },
      existing?.version ?? 0,
    );
    return sendJson(c, emailList(await deps.store.users.get(claims.login), claims.email));
  });

  api.delete("/user/emails", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const address = (c.req.query("email") ?? "").trim().toLowerCase();
    if (!address) return apiError(c, 422, "email is required.");

    const existing = await deps.store.users.get(claims.login);
    const emails = (existing?.emails ?? []).filter((entry) => entry.address !== address);
    if (emails.length === (existing?.emails ?? []).length) {
      return apiError(c, 404, "Not Found");
    }
    // The account still needs a primary, so promote the first verified one.
    if (!emails.some((entry) => entry.primary)) {
      const next = emails.find((entry) => entry.verified) ?? emails[0];
      if (next) next.primary = true;
    }

    await deps.store.users.put(
      { ...existing!, emails, version: (existing?.version ?? 0) + 1, updatedAt: deps.now() },
      existing?.version ?? 0,
    );
    return c.body(null, 204);
  });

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
  api.get("/orgs/:org", async (c) => {
    const org = c.req.param("org");
    const claims = c.get("claims");
    if (!(await visibleGroup(deps, await accessOf(c), org)))
      return c.json({ message: "Not Found" }, 404);

    return sendJson(c, groupJson(deps, org, await deps.store.groups.get(org)));
  });
}
