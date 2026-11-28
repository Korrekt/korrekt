import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

/** A real 1×1 PNG, because the upload is decoded rather than sniffed (0061). */
const PNG_1X1 = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
);

function upload(bytes: Uint8Array = PNG_1X1): FormData {
  const form = new FormData();
  form.set("avatar", new File([bytes], "icon.png", { type: "image/png" }));
  return form;
}

describe("a repository has an icon (0108)", () => {
  test("an admin uploads one, the audit log records it, and /avatars serves the bytes", async () => {
    const { web, store, signedIn } = fixture();
    const cookie = await signedIn();

    const uploaded = await web.request("/acme/widgets/settings/icon", {
      method: "POST",
      headers: { cookie },
      body: upload(),
      redirect: "manual",
    });
    expect(uploaded.status).toBe(303);

    // Stored under the repository's key, in the same collection people's faces use.
    const record = await store.avatars.get("acme/widgets");
    expect(record).toBeDefined();
    expect(record?.contentType).toBe("image/jpeg");

    // Two path segments, not one encoded key: that is how the reader matches it.
    const served = await web.request(`/avatars/acme/widgets?v=${record?.hash}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(served.headers.get("cache-control")).toContain("immutable");
    expect((await served.arrayBuffer()).byteLength).toBeGreaterThan(0);

    // Without the version the browser must ask again, or removing it leaves the old face.
    const unversioned = await web.request("/avatars/acme/widgets");
    expect(unversioned.headers.get("cache-control")).toBe("no-cache");

    const audited = (await store.audit.list()).filter((row) => row.action === "repo.icon");
    expect(audited).toHaveLength(1);
    expect(audited[0]?.scope).toBe("acme/widgets");

    // The settings page owns the picture: it draws the current one and offers both forms.
    const settings = await (
      await web.request("/acme/widgets/settings/general", { headers: { cookie } })
    ).text();
    expect(settings).toContain('action="/acme/widgets/settings/icon"');
    expect(settings).toContain("Replace icon");
    expect(settings).toContain(`/avatars/acme/widgets?v=${record?.hash}`);

    const removed = await web.request("/acme/widgets/settings/icon/delete", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(removed.status).toBe(303);
    expect(await store.avatars.has("acme/widgets")).toBe(false);
    expect((await store.audit.list()).filter((row) => row.action === "repo.icon")).toHaveLength(2);
  });

  test("someone who cannot administer the repository is refused, and nothing is stored", async () => {
    const { web, store, signedIn } = fixture({ repo: { permissions: { admin: false } } });
    const cookie = await signedIn();

    const refused = await web.request("/acme/widgets/settings/icon", {
      method: "POST",
      headers: { cookie },
      body: upload(),
      redirect: "manual",
    });
    expect(refused.status).toBe(403);
    expect(await store.avatars.has("acme/widgets")).toBe(false);
    expect((await store.audit.list()).filter((row) => row.action === "repo.icon")).toHaveLength(0);
  });

  test("the repository list draws the icon when there is one and the glyph when there is not", async () => {
    const { web, store, signedIn } = fixture({
      userRepos: [
        { full_name: "acme/widgets", private: false },
        { full_name: "hubot/ghost", private: false },
      ],
    });
    const cookie = await signedIn();

    const before = await (await web.request("/repositories", { headers: { cookie } })).text();
    const plainRows = before.split('<li class="list__row">').slice(1);
    // Nothing uploaded: both rows keep the repository glyph the page has always drawn.
    expect(plainRows).toHaveLength(2);
    for (const row of plainRows) {
      expect(row).not.toContain("/avatars/");
      expect(row).toContain('class="icon"');
    }

    await store.avatars.put(
      {
        id: "acme/widgets",
        version: 1,
        login: "acme/widgets",
        file: "acme_widgets-deadbeef.jpg",
        contentType: "image/jpeg",
        hash: "deadbeef",
        updatedAt: 0,
      },
      0,
    );

    const page = await (await web.request("/repositories", { headers: { cookie } })).text();
    const rows = page.split('<li class="list__row">').slice(1);
    const withIcon = rows.find((row) => row.includes("acme/widgets")) ?? "";
    const fallback = rows.find((row) => row.includes("hubot/ghost")) ?? "";

    expect(withIcon).toContain("/avatars/acme/widgets?v=deadbeef");
    // The repository without one is unchanged: the glyph in the same slot, not a hole.
    expect(fallback).not.toContain("/avatars/");
    expect(fallback).toContain('class="icon"');

    const repoPage = await (await web.request("/acme/widgets", { headers: { cookie } })).text();
    expect(repoPage).toContain('class="repo-head"');
    expect(repoPage).toContain("/avatars/acme/widgets?v=deadbeef");
  });
});
