import { describe, expect, test } from "bun:test";

import { avatarKey } from "../../src/store/objects";
import { mintToken } from "../../src/enroute/hooks/token";

import { NOW, fixture, installCleanup, sessionCookie } from "./fixtures";

installCleanup();

/** One stored avatar: a record in the avatars collection and the object row it names. */
async function seedAvatar(
  store: Awaited<ReturnType<typeof fixture>>["store"],
  owner: string,
  file: string,
) {
  await store.objects.put(avatarKey(file), Uint8Array.from([1, 2, 3]), "image/jpeg");
  await store.avatars.put(
    {
      id: owner,
      version: 1,
      login: owner,
      file,
      contentType: "image/jpeg",
      hash: "deadbeef",
      updatedAt: NOW,
    },
    0,
  );
}

describe("a deleted subject takes its avatar with it (0108)", () => {
  test("deleting a repository removes its icon and the bytes behind it", async () => {
    const { request, store } = await fixture();
    await seedAvatar(store, "acme/widgets", "acme_widgets-deadbeef.jpg");

    const deleted = await request("/api/v3/repos/acme/widgets", { method: "DELETE" });
    expect(deleted.status).toBe(204);
    expect(await store.avatars.has("acme/widgets")).toBe(false);
    expect(await store.objects.get(avatarKey("acme_widgets-deadbeef.jpg"))).toBeUndefined();
  });

  test("deleting a group removes its avatar and the bytes behind it", async () => {
    const { request, store } = await fixture();
    await store.groups.put(
      {
        id: "zebra",
        version: 1,
        key: "zebra",
        name: "Zebra",
        description: "",
        createdAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
      },
      0,
    );
    await seedAvatar(store, "zebra", "zebra-deadbeef.jpg");

    // The fixture's token writes acme; administering zebra needs that claim.
    const token = mintToken(
      {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:zebra:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-zebra",
      },
      "test-secret",
    );
    const deleted = await request("/api/v3/orgs/zebra", {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(deleted.status).toBe(204);
    expect(await store.avatars.has("zebra")).toBe(false);
    expect(await store.objects.get(avatarKey("zebra-deadbeef.jpg"))).toBeUndefined();
  });

  test("deleting an account removes its avatar and the bytes behind it", async () => {
    const { app, store } = await fixture();
    const cookie = await sessionCookie(app, { login: "octocat", sub: "user-1", groups: [] });
    await seedAvatar(store, "octocat", "octocat-deadbeef.jpg");

    const deleted = await app.request("/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "octocat" }).toString(),
      redirect: "manual",
    });
    expect(deleted.status).toBe(303);
    expect(await store.avatars.has("octocat")).toBe(false);
    expect(await store.objects.get(avatarKey("octocat-deadbeef.jpg"))).toBeUndefined();
  });

  test("a repository with no icon is deleted the same way", async () => {
    const { request, store } = await fixture();

    const deleted = await request("/api/v3/repos/acme/widgets", { method: "DELETE" });
    expect(deleted.status).toBe(204);
    expect(await store.repositories.has("acme/widgets")).toBe(false);
  });
});
