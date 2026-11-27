import { describe, expect, test } from "bun:test";

import { README, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("anonymous read", () => {
  test("a public repository is readable without a credential", async () => {
    const { app } = await fixture();

    const repo = await app.request("/api/v3/repos/acme/widgets");
    expect(repo.status).toBe(200);
    const body = await json(repo);
    expect(body.full_name).toBe("acme/widgets");
    // No viewer means no star state: the header renders no buttons instead of a
    // button that would only bounce the visitor to the login page.
    expect(body.viewer_starred).toBeUndefined();

    const readme = await app.request("/api/v3/repos/acme/widgets/contents/README.md");
    expect(readme.status).toBe(200);

    const home = await app.request("/repositories");
    const homeMarkup = await home.text();
    expect(homeMarkup).toContain("acme/widgets");
    expect(homeMarkup).toContain("Sign in");

    const page = await app.request("/acme/widgets");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("README.md");
  });

  test("the public listing never includes a private repository", async () => {
    const { app, store } = await fixture();
    const meta = await store.repositories.get("acme/widgets");
    expect(meta).toBeDefined();
    await store.repositories.put(
      { ...meta!, private: true, version: meta!.version + 1 },
      meta!.version,
    );

    expect((await app.request("/api/v3/repos/acme/widgets")).status).toBe(401);

    const listing = await app.request("/api/v3/repositories");
    expect(listing.status).toBe(200);
    expect(await json(listing)).toEqual([]);

    const home = await app.request("/repositories");
    expect(await home.text()).not.toContain("acme/widgets");
  });

  test("a write without a credential is refused", async () => {
    const { app } = await fixture();

    const issue = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(issue.status).toBe(401);

    expect((await app.request("/api/v3/user")).status).toBe(401);
    expect((await app.request("/api/v3/user/repos")).status).toBe(401);
  });
});

describe("stars, watches and counters", () => {
  test("starring and watching are reflected in the repository document", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const before = await json(await request(base));
    expect(before.stargazers_count).toBe(0);
    expect(before.subscribers_count).toBe(0);
    expect(before.viewer_starred).toBe(false);
    expect(before.viewer_watching).toBe(false);

    expect((await request("/api/v3/user/starred/acme/widgets", { method: "PUT" })).status).toBe(
      204,
    );
    const watch = await request(`${base}/subscription`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscribed: true }),
    });
    expect(watch.status).toBe(200);

    const after = await json(await request(base));
    expect(after.stargazers_count).toBe(1);
    expect(after.watchers_count).toBe(1);
    expect(after.subscribers_count).toBe(1);
    expect(after.viewer_starred).toBe(true);
    expect(after.viewer_watching).toBe(true);

    await request("/api/v3/user/starred/acme/widgets", { method: "DELETE" });
    const unstarred = await json(await request(base));
    expect(unstarred.stargazers_count).toBe(0);
    expect(unstarred.viewer_starred).toBe(false);
  });

  test("open_issues_count counts open issues", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    expect((await json(await request(base))).open_issues_count).toBe(0);

    const issue = await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Counting" }),
    });
    const created = await json<{ number: number }>(issue);
    expect((await json(await request(base))).open_issues_count).toBe(1);

    await request(`${base}/issues/${created.number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });
    expect((await json(await request(base))).open_issues_count).toBe(0);
  });

  test("the repository header stars and unstars from the browser", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const page = await app.request("/acme/widgets", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain('action="/acme/widgets/star"');
    expect(markup).toContain('action="/acme/widgets/watch"');

    const starred = await app.request("/acme/widgets/star", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(starred.status).toBe(303);

    const starredPage = await app.request("/acme/widgets", { headers: { cookie } });
    const starredMarkup = await starredPage.text();
    expect(starredMarkup).toContain('action="/acme/widgets/unstar"');
    expect(starredMarkup).toContain("Starred");

    const unstarred = await app.request("/acme/widgets/unstar", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(unstarred.status).toBe(303);
    const back = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await back.text()).toContain('action="/acme/widgets/star"');
  });

  test("a star action without a session goes to the login page", async () => {
    const { app } = await fixture();
    const response = await app.request("/acme/widgets/star", {
      method: "POST",
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });
});

describe("advertised repository URLs answer", () => {
  test("contributors_url answers the authors the commit log proves", async () => {
    const { request } = await fixture();
    const repository = await json(await request("/api/v3/repos/acme/widgets"));
    expect(repository.contributors_url).toBe(
      "http://api.github.localhost/repos/acme/widgets/contributors",
    );

    const response = await request("/api/v3/repos/acme/widgets/contributors");
    expect(response.status).toBe(200);
    const contributors = await json(response);
    expect(contributors).toHaveLength(1);
    expect(contributors[0]).toMatchObject({
      login: "octocat",
      type: "User",
      contributions: 1,
    });
    expect(typeof contributors[0].id).toBe("number");
  });
});
