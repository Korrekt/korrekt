import { describe, expect, test } from "bun:test";

import { NOW, PNG_64, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("profile and account depth", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    login: string,
    groups = "",
  ) {
    return sessionCookie(app, {
      login,
      sub: `user-${login}`,
      groups: groups.split(",").filter(Boolean),
    });
  }

  test("accepts a PNG avatar, serves it with a hash, and refuses SVG", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:admin");

    const form = new FormData();
    form.set("avatar", new File([PNG_64], "face.png", { type: "image/png" }));

    const uploaded = await app.request("/settings/avatar", {
      method: "POST",
      headers: { cookie },
      body: form,
      redirect: "manual",
    });
    expect(uploaded.status).toBe(303);

    const served = await app.request("/avatars/octocat?v=whatever");
    expect(served.status).toBe(200);
    // Re-encoded on the way in, so what is served is the JPEG this process made (0061).
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(served.headers.get("cache-control")).toContain("immutable");

    // The header carries the same face, with the hash so a re-upload is a new URL.
    const home = await (await app.request("/repositories", { headers: { cookie } })).text();
    expect(home).toContain("/avatars/octocat?v=");

    const svg = new FormData();
    svg.set(
      "avatar",
      new File([new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')], "x.svg", {
        type: "image/svg+xml",
      }),
    );
    const refused = await app.request("/settings/avatar", {
      method: "POST",
      headers: { cookie },
      body: svg,
      redirect: "manual",
    });
    expect(refused.status).toBe(422);

    // Bytes that claim to be a PNG but are only a header are not an image.
    const notAnImage = new FormData();
    notAnImage.set(
      "avatar",
      new File([new TextEncoder().encode("\x89PNG\r\n\x1a\n not really")], "fake.png", {
        type: "image/png",
      }),
    );
    const undecodable = await app.request("/settings/avatar", {
      method: "POST",
      headers: { cookie },
      body: notAnImage,
      redirect: "manual",
    });
    expect(undecodable.status).toBe(422);
  });

  test("adds an address, verifies it by token and makes it primary", async () => {
    const { app, deps } = await fixture();
    deps.mailFrom = "korrekt@localhost";
    const cookie = await signIn(app, "octocat");

    const added = await app.request("/api/v3/user/emails", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "octo@example.com" }),
    });
    expect(added.status).toBe(201);

    const record = (await deps.store.users.get("octocat"))!;
    const token = record.emails?.[0]?.token;
    expect(token).toBeDefined();
    // Unverified addresses cannot be primary.
    const refused = await app.request("/api/v3/user/emails", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "octo@example.com", primary: true }),
    });
    expect(refused.status).toBe(422);

    const verified = await app.request(`/settings/emails/verify?token=${token}`, {
      headers: { cookie },
      redirect: "manual",
    });
    expect(verified.status).toBe(303);
    expect((await deps.store.users.get("octocat"))?.emails?.[0]).toMatchObject({
      verified: true,
      primary: true,
    });

    const promoted = await app.request("/api/v3/user/emails", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "octo@example.com", primary: true }),
    });
    expect(promoted.status).toBe(200);
  });

  test("signing out everywhere revokes the other session immediately", async () => {
    const { app } = await fixture();
    const first = await signIn(app, "octocat");
    const second = await signIn(app, "octocat");

    const alive = await app.request("/settings/sessions", { headers: { cookie: second } });
    expect(alive.status).toBe(200);
    expect(await alive.text()).toContain("Signed-in browsers");

    await app.request("/settings/sessions/revoke", {
      method: "POST",
      headers: { cookie: second, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
      redirect: "manual",
    });

    // Both cookies are now refused: the first by revocation, the second too.
    for (const cookie of [first, second]) {
      const after = await app.request("/settings/sessions", {
        headers: { cookie },
        redirect: "manual",
      });
      expect(after.status).toBe(303);
    }
  });

  test("follows and unfollows, with real counters", async () => {
    const { app, deps, request } = await fixture();
    const cookie = await signIn(app, "octocat");
    // dana needs an account of her own: a profile nobody owns, owns a repository for or
    // holds a claim on is a 404, and unfollowing her would otherwise make her vanish.
    await deps.store.users.put({ id: "dana", version: 1, login: "dana", updatedAt: NOW }, 0);

    const followed = await app.request("/api/v3/user/following/dana", {
      method: "PUT",
      headers: { cookie },
    });
    expect(followed.status).toBe(204);

    const listed = await request("/api/v3/users/dana/followers");
    const followers = await json(listed);
    expect(followers.map((entry: { login: string }) => entry.login)).toContain("octocat");

    const profile = await json(await request("/api/v3/users/dana"));
    expect(profile.followers).toBe(1);

    const unfollowed = await app.request("/api/v3/user/following/dana", {
      method: "DELETE",
      headers: { cookie },
    });
    expect(unfollowed.status).toBe(204);
    expect((await json(await request("/api/v3/users/dana"))).followers).toBe(0);
  });

  test("exports the account and refuses deletion while it is a group's only admin", async () => {
    const { app, deps } = await fixture();
    deps.membershipDefault = "korrekt";
    const cookie = await signIn(app, "octocat", "korrekt:admin");

    await app.request("/api/v3/orgs/acme", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme" }),
    });

    const exported = await app.request("/settings/export", { headers: { cookie } });
    expect(exported.status).toBe(200);
    const payload = await json(exported);
    expect(payload.login).toBe("octocat");
    expect(Array.isArray(payload.repositories)).toBe(true);

    const refused = await app.request("/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "octocat" }).toString(),
      redirect: "manual",
    });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("acme");
  });
});
