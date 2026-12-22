import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";
import { accessFromClaims } from "../../src/policy/access";
import { createRepositoryRecord } from "../../src/api/v3/repos/create";

import { NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("the visibility ladder", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    groups = "korrekt:acme:write",
  ) {
    return sessionCookie(app, { groups: groups.split(",").filter(Boolean) });
  }

  test("a repository under a person is theirs and starts private", async () => {
    const { app, deps } = await fixture();
    // Nobody's group: before 0075 this was a 403 on create and a 404 on every read, because
    // `organisation` names a group and a login is not one.
    const dana = mintToken(
      {
        sub: "user-dana",
        login: "dana",
        groups: [],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-dana",
      },
      "test-secret",
    );

    const created = await app.request("/api/v3/user/repos", {
      method: "POST",
      headers: { authorization: `Bearer ${dana}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "notebook" }),
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({
      full_name: "dana/notebook",
      visibility: "private",
      private: true,
    });

    const stored = await deps.store.repositories.get("dana/notebook");
    expect(stored?.visibility).toBe("private");
    expect(stored?.private).toBe(true);
  });

  test("the wire carries the rung, and the boolean agrees with it", async () => {
    const { request } = await fixture();

    const created = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "internal-tools", visibility: "internal" }),
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({ visibility: "internal", private: true });

    // The filter answers the rung it was asked for, and nothing from another one. The
    // fixture's registry is what the listing walks, so the repository it holds is the one
    // the filter is asked about.
    await request("/api/v3/repos/acme/widgets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "organisation" }),
    });
    const at = async (visibility: string) =>
      (
        await json<Array<{ full_name: string }>>(
          await request(`/api/v3/users/acme/repos?visibility=${visibility}`),
        )
      ).map((repo) => repo.full_name);
    expect(await at("organisation")).toEqual(["acme/widgets"]);
    expect(await at("internal")).toEqual([]);

    const edited = await request("/api/v3/repos/acme/internal-tools", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "public" }),
    });
    expect(await json(edited)).toMatchObject({ visibility: "public", private: false });

    // A client written before the ladder sends `private`. It still means what it meant.
    const legacy = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "legacy-client", private: true }),
    });
    expect(await json(legacy)).toMatchObject({ visibility: "organisation", private: true });
  });

  test("the create form asks for one of four, and sends the answer", async () => {
    const { app, request } = await fixture();
    const cookie = await sessionCookie(app);

    const form = await (await app.request("/new", { headers: { cookie } })).text();
    for (const [value, label] of [
      ["public", "Public"],
      ["internal", "Internal"],
      ["organisation", "Organisation"],
      ["private", "Private"],
    ]) {
      expect(form).toContain(`name="visibility" value="${value}"`);
      expect(form).toContain(`<b>${label}</b>`);
    }
    // Private is where a new repository starts: the owner is the common case, and
    // `organisation` only means something once a group is named as the owner (0075).
    expect(form).toMatch(/value="private"\s+checked/);

    const created = await app.request("/new", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        owner: "acme",
        name: "quiet-thing",
        visibility: "private",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    // The redirect is a path on this site, built from the created name, never a value the
    // form chose verbatim.
    expect(created.headers.get("location")).toBe("/acme/quiet-thing");
    expect(await json(await request("/api/v3/repos/acme/quiet-thing"))).toMatchObject({
      visibility: "private",
      private: true,
    });
  });

  test("the create form refuses an owner that is not one namespace", async () => {
    const { app, deps } = await fixture();
    const cookie = await sessionCookie(app);
    const before = (await deps.store.repositories.list()).map((meta) => meta.key).sort();

    // The owner becomes a URL path segment on the internal create call and the prefix of
    // the repository key. A slash or a query in it steered that call at another endpoint
    // (`../repos/acme/widgets/labels` was answered with success), so it must be one name.
    for (const owner of ["acme/repos?x=", "../repos/acme/widgets/labels?x=", "..", "acme name"]) {
      const posted = await app.request("/new", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ owner, name: "sneaky", visibility: "private" }).toString(),
        redirect: "manual",
      });
      expect(posted.status).toBe(422);
      expect(posted.headers.get("location")).toBeNull();
    }

    const after = (await deps.store.repositories.list()).map((meta) => meta.key).sort();
    expect(after).toEqual(before);
  });

  test("the API refuses an owner that is not one namespace, whoever the caller is", async () => {
    const { deps } = await fixture();
    // A slot in a path is not a login or a group key. GraphQL reaches this function with
    // an owner decoded from a node id, so the rule lives here and not only in the form.
    const claims = {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:admin"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-admin",
    };
    for (const owner of ["acme/repos?x=", "..", "acme name"]) {
      const outcome = await createRepositoryRecord(deps, {
        owner,
        body: { name: "sneaky" },
        claims,
        access: await accessFromClaims(deps.store, claims),
        audit: {},
      });
      expect(outcome).toEqual({ ok: false, status: 422, message: "Owner is invalid." });
    }
  });

  test("the settings form answers with the rung it has, and the page draws it", async () => {
    const { app } = await fixture();
    // Repository settings are for the people who administer the repository (0005).
    const cookie = await signIn(app, "korrekt:acme:admin");

    const settings = await (
      await app.request("/acme/widgets/settings/general", { headers: { cookie } })
    ).text();
    expect(settings).toContain('name="visibility" value="private"');
    expect(settings).toMatch(/value="public"\s+checked/);

    const saved = await app.request("/acme/widgets/settings", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ visibility: "internal" }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);

    const page = await (await app.request("/acme/widgets", { headers: { cookie } })).text();
    expect(page).toContain("pill--internal");
    expect(page).toContain("Internal");
  });
});

describe("notification repository visibility", () => {
  function thread(
    repo: string,
    id: string,
    subject: { type?: "issue" | "pull" | "release" | "repository"; number?: number } = {},
  ) {
    return {
      id,
      version: 1,
      login: "octocat",
      repo,
      subjectType: subject.type ?? ("issue" as const),
      ...(subject.number !== undefined ? { subjectNumber: subject.number } : {}),
      reason: "comment" as const,
      title: "Widgets",
      url: `http://github.localhost/${repo}/issues/1`,
      unread: true,
      updatedAt: NOW,
    };
  }

  test("private follows the repository record instead of a constant", async () => {
    const { request, store } = await fixture();
    await store.notifications.put(thread("acme/widgets", "n-1"), 0);

    const listed = await json(await request("/api/v3/notifications"));
    expect(listed[0].repository.private).toBe(false);

    const meta = (await store.repositories.get("acme/widgets"))!;
    await store.repositories.put(
      { ...meta, private: true, version: meta.version + 1 },
      meta.version,
    );

    const after = await json(await request("/api/v3/notifications"));
    expect(after[0].repository.private).toBe(true);
  });

  test("a thread whose repository record is gone does not claim privacy", async () => {
    const { request, store } = await fixture();
    await store.notifications.put(thread("acme/gone", "n-2"), 0);

    const listed = await json(await request("/api/v3/notifications"));
    expect(listed[0].repository.private).toBe(false);
  });

  test("a thread names its record, and the inbox links to the page not the API", async () => {
    const { app, request, store, session } = await fixture();
    await store.notifications.put(thread("acme/widgets", "n-3", { type: "issue", number: 7 }), 0);
    await store.notifications.put(thread("acme/widgets", "n-4", { type: "pull", number: 12 }), 0);

    const listed = await json(await request("/api/v3/notifications"));
    const issue = listed.find(
      (entry: { id: number; subject: { number?: number } }) => entry.subject.number === 7,
    );
    expect(issue.subject).toMatchObject({ type: "Issue", number: 7 });
    expect(issue.subject.url).toBe("http://api.github.localhost/repos/acme/widgets/issues/7");

    const token = await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW);
    const page = await (
      await app.request("/notifications", {
        headers: { cookie: `korrekt_session=${token}` },
      })
    ).text();
    expect(page).toContain('href="/acme/widgets/issues/7"');
    // A notification about a pull opens the pulls console, not the issues one.
    expect(page).toContain('href="/acme/widgets/pull/12"');
    expect(page).not.toContain("http://api.github.localhost/repos/acme/widgets/issues/7");
    // Read/unread has its own mark: the open/shut glyphs describe a record, and a
    // notification about a closed issue would have worn the green "open" ring.
    expect(page).toContain('class="notify-mark"');
    expect(page).toContain('aria-label="Unread"');
    expect(page).not.toContain('state state--open state__icon" aria-label="Unread"');

    // Marking a thread read is not an event: `updated_at` is when the thing happened, so
    // the row keeps its place in a newest-first list and its age.
    const read = await request(`/api/v3/notifications/threads/${listed[0].id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ read: true }),
    });
    expect(read.status).toBe(200);
    const after = await json(await request("/api/v3/notifications"));
    const same = after.find((entry: { id: number }) => entry.id === listed[0].id);
    expect(same.unread).toBe(false);
    expect(same.updated_at).toBe(listed[0].updated_at);
    expect(same.last_read_at).not.toBe(null);
  });
});
