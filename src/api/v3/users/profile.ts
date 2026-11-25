import type { Hono } from "hono";

import type { UserRecord } from "../../../store/types";
import { apiError, sendJson, userJson, type ApiDeps, type ApiEnv } from "../helpers";
import { emailList, text } from "./shared";

export function registerUserProfiles(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
}
