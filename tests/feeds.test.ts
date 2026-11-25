import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { atomFeed, escapeXml } from "../src/lib/atom";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function token(groups: string[] = []): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    "feed-secret",
  );
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-feeds-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  for (const [key, visibility] of [
    ["acme/public", "public"],
    ["acme/private", "private"],
  ] as const) {
    await store.repositories.put(
      {
        id: key,
        key,
        description: "",
        private: visibility !== "public",
        visibility,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      0,
    );
  }

  const publicRepo = store.repo("acme/public");
  await publicRepo.issues.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "A <script> title",
      body: "Body with & an ampersand",
      state: "open",
      locked: false,
      author: { sub: "user-1", login: "octocat" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  await publicRepo.releases.put(
    {
      id: "r1",
      version: 1,
      tagName: "v1.0",
      name: "First",
      body: "Released",
      draft: false,
      prerelease: false,
      target: "main",
      author: { sub: "user-2", login: "alice" },
      createdAt: NOW - 100,
      publishedAt: NOW - 100,
      assets: [],
    },
    0,
  );
  // A draft release is not public activity.
  await publicRepo.releases.put(
    {
      id: "r2",
      version: 1,
      tagName: "v2.0",
      name: "Draft",
      body: "",
      draft: true,
      prerelease: false,
      target: "main",
      author: { sub: "user-2", login: "alice" },
      createdAt: NOW,
      assets: [],
    },
    0,
  );

  const privateRepo = store.repo("acme/private");
  await privateRepo.issues.put(
    {
      id: "2",
      version: 1,
      number: 2,
      title: "My private note",
      body: "",
      state: "open",
      locked: false,
      author: { sub: "user-1", login: "octocat" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW - 10,
      updatedAt: NOW - 10,
    },
    0,
  );
  await privateRepo.issues.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Secret",
      body: "",
      state: "open",
      locked: false,
      author: { sub: "user-3", login: "mallory" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );

  const deps: ApiDeps = {
    enroute: {} as EnrouteClient,
    store,
    registry: {
      ready: () => true,
      has: () => true,
      keys: () => ["acme/public", "acme/private"],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "feed-secret",
    now: () => NOW,
  };
  return { api: createApiV3(deps), store, deps };
}

describe("the Atom writer", () => {
  test("escapes every value a record supplies", () => {
    const xml = atomFeed({
      id: "http://x/feed",
      title: "A & B",
      link: "http://x",
      updated: NOW,
      entries: [
        {
          id: "http://x/1",
          title: "A <script> title",
          updated: NOW,
          link: "http://x/1?a=1&b=2",
          summary: "Body with & an ampersand",
          author: "o'brien",
        },
      ],
    });
    expect(xml).toContain("A &amp; B");
    expect(xml).toContain("A &lt;script&gt; title");
    expect(xml).toContain("http://x/1?a=1&amp;b=2");
    expect(xml).toContain("o&apos;brien");
    expect(xml).not.toContain("<script>");
    expect(escapeXml("<&>")).toBe("&lt;&amp;&gt;");
  });

  test("an empty feed is still a valid document", () => {
    const xml = atomFeed({
      id: "http://x",
      title: "t",
      link: "http://x",
      updated: NOW,
      entries: [],
    });
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(xml).toContain("</feed>");
    expect(xml).not.toContain("<entry>");
  });
});

describe("/feeds (0084)", () => {
  test("advertises only the URLs this deployment serves", async () => {
    const { api } = await fixture();
    const response = await api.request("/feeds");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, string>;
    for (const key of [
      "timeline_url",
      "user_url",
      "current_user_public_url",
      "current_user_url",
      "current_user_actor_url",
    ]) {
      expect(body[key]).toContain("/feeds/");
    }
    expect(body.security_advisories_url).toBe("");
    expect(body.repository_discussions_url).toBe("");
  });

  test("a public repository's feed answers anonymously, and private is a 404", async () => {
    const { api } = await fixture();
    const publicFeed = await api.request("/feeds/repos/acme/public");
    expect(publicFeed.status).toBe(200);
    expect(publicFeed.headers.get("content-type")).toContain("application/atom+xml");
    const xml = await publicFeed.text();
    expect(xml).toContain("<title>#1 A &lt;script&gt; title</title>");
    expect(xml).toContain("First"); // the published release
    expect(xml).not.toContain("Draft"); // drafts are not public activity

    const privateFeed = await api.request("/feeds/repos/acme/private");
    expect(privateFeed.status).toBe(404);
  });

  test("a person's feed is public activity only", async () => {
    const { api } = await fixture();
    const response = await api.request("/feeds/users/octocat");
    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain("A &lt;script&gt; title");
    // alice's release is public too, but it is not octocat's activity.
    expect(xml).not.toContain("First");
  });

  test("the timeline needs a credential and then shows what the reader may read", async () => {
    const { api } = await fixture();
    expect((await api.request("/feeds/timeline")).status).toBe(401);

    const signedIn = await api.request("/feeds/timeline", {
      headers: { authorization: `Bearer ${token(["korrekt:acme:write"])}` },
    });
    expect(signedIn.status).toBe(200);
    const xml = await signedIn.text();
    // The write group reaches both repositories, so the private issue is in the feed.
    expect(xml).toContain("Secret");
  });

  test("current_user_public leaves out what a public feed must not show", async () => {
    const { api } = await fixture();
    const header = { authorization: `Bearer ${token(["korrekt:acme:write"])}` };

    const all = await api.request("/feeds/current_user", { headers: header });
    const own = await all.text();
    // The reader's own record in a private repository is the difference between the two.
    expect(own).toContain("My private note");

    const publicOnly = await api.request("/feeds/current_user_public", { headers: header });
    const xml = await publicOnly.text();
    expect(xml).not.toContain("My private note");
    expect(xml).toContain("A &lt;script&gt; title");
  });
});
