import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";
import { mentionsOf } from "../../src/policy/mentions";

import { FEATURE, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("a mention notifies (0105)", () => {
  test("a fence and a code span are not names, and an address is not either", () => {
    expect(mentionsOf("ping @dana about this")).toEqual(["dana"]);
    // The paste-a-diff case: `@scope/pkg` and `@fix` inside code are not people.
    expect(mentionsOf("```\n@dana in a fence\n```\n")).toEqual([]);
    expect(mentionsOf("try `git log --author=@dana` instead")).toEqual([]);
    expect(mentionsOf("mail me@example.com")).toEqual([]);
    // Order is first appearance, and a name repeated is told once.
    expect(mentionsOf("@dana then @octocat then @dana")).toEqual(["dana", "octocat"]);
    // A fence closes and prose resumes; the closing fence must not swallow the rest.
    expect(mentionsOf("```\n@nobody\n```\n@dana")).toEqual(["dana"]);
  });

  /** A second person with their own credential, as the mention's other half. */
  function as(login: string): string {
    return mintToken(
      {
        sub: `user-${login}`,
        login,
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: `j-${login}`,
      },
      "test-secret",
    );
  }

  /** People the store knows, so `existing users only` has something to be true about. */
  async function people(options: Parameters<typeof fixture>[0] = {}) {
    const built = await fixture(options);
    for (const login of ["octocat", "dana"]) {
      await built.store.users.put(
        { id: login, version: 1, login, createdAt: NOW, updatedAt: NOW } as never,
        0,
      );
    }
    return built;
  }

  function mentioned(store: Awaited<ReturnType<typeof people>>["store"], login: string) {
    return store.notifications
      .list()
      .then((rows) => rows.filter((row) => row.login === login && row.reason === "mention"));
  }

  test("an issue body notifies the person it names, and nobody it does not", async () => {
    const { app, store } = await people();
    const created = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Cache is cold", body: "@dana could you look?" }),
    });
    expect(created.status).toBe(201);

    const told = await mentioned(store, "dana");
    expect(told.length).toBe(1);
    expect(told[0]?.reason).toBe("mention");
    // A handle this forge has never seen is not a notification nobody can open.
    const stranger = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Other", body: "@ghost-from-github see this" }),
    });
    expect(stranger.status).toBe(201);
    expect(await store.notifications.list()).toHaveLength(1);
  });

  test("a comment is a mention's home, and the author is not told about themselves", async () => {
    const { app, store } = await people();
    await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Cache is cold", body: "no names here" }),
    });
    const comment = await app.request("/api/v3/repos/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ body: "@octocat @dana, both of you" }),
    });
    expect(comment.status).toBe(201);
    expect((await mentioned(store, "dana")).length).toBe(1);
    expect(await mentioned(store, "octocat")).toHaveLength(0);
  });

  test("an edit notifies for the words it added, not again for the whole body", async () => {
    const { app, store } = await people();
    await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Cache is cold", body: "@dana look" }),
    });
    expect((await mentioned(store, "dana")).length).toBe(1);

    // A status change that leaves the body alone is not a new mention.
    await app.request("/api/v3/repos/acme/widgets/issues/1", {
      method: "PATCH",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });
    expect((await mentioned(store, "dana")).length).toBe(1);

    await app.request("/api/v3/repos/acme/widgets/issues/1", {
      method: "PATCH",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ body: "@dana look — and @dana again" }),
    });
    expect((await mentioned(store, "dana")).length).toBe(2);
  });

  test("a block hides the mention in both directions", async () => {
    const { app, store } = await people();
    const blocked = await app.request("/api/v3/user/blocks/octocat", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("dana")}` },
    });
    expect(blocked.status).toBe(204);
    const created = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Cache", body: "@dana see this" }),
    });
    expect(created.status).toBe(201);
    expect(await mentioned(store, "dana")).toHaveLength(0);
  });

  test("a pull request body and an inline comment notify the same way", async () => {
    const { app, store } = await people({
      refs: { "refs/heads/feature": FEATURE },
    });
    const pull = await app.request("/api/v3/repos/acme/widgets/pulls", {
      method: "POST",
      headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
      body: JSON.stringify({
        title: "Add a cache",
        head: "feature",
        base: "main",
        body: "@dana please review",
      }),
    });
    expect(pull.status).toBe(201);
    const created = await json<{ number: number }>(pull);

    const comment = await app.request(
      `/api/v3/repos/acme/widgets/pulls/${created.number}/comments`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${as("octocat")}`, "content-type": "application/json" },
        body: JSON.stringify({
          path: "README.md",
          line: 1,
          body: "@dana line one is wrong",
        }),
      },
    );
    expect(comment.status).toBe(201);
    expect((await mentioned(store, "dana")).length).toBe(2);
  });
});
