import { describe, expect, test } from "bun:test";

import { NOW, README, fixture, installCleanup, sessionCookie } from "./fixtures";

installCleanup();

describe("sessions", () => {
  test("round-trips, refuses a tampered token, and expires", async () => {
    const { session } = await fixture();
    const token = await session.issue(
      { sub: "user-1", login: "octocat", groups: ["korrekt:acme:read"] },
      NOW,
    );

    expect(token).toBeTruthy();
    const claims = await session.verify(token ?? "", NOW);
    expect(claims?.login).toBe("octocat");
    expect(claims?.groups).toEqual(["korrekt:acme:read"]);

    expect(await session.verify(`${token}x`, NOW)).toBeUndefined();
    expect(await session.verify(token ?? "", NOW + 9 * 60 * 60)).toBeUndefined();
  });
});

describe("web UI", () => {
  test("renders the signed-out home, signs in, and browses a repository", async () => {
    const { app, session } = await fixture();

    const signedOut = await app.request("/repositories");
    expect(signedOut.status).toBe(200);
    expect(await signedOut.text()).toContain("Sign in");

    const cookie = await sessionCookie(app);
    expect(cookie).toContain("korrekt_session=");

    const home = await app.request("/repositories", { headers: { cookie } });
    expect(await home.text()).toContain("acme/widgets");

    const repo = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await repo.text()).toContain("README.md");

    const created = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug", body: "It broke." }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/acme/widgets/issues?selected=1");

    // The issue is read and answered in the console, and its own page is the way there.
    const detail = await app.request("/acme/widgets/issues/1", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(detail.status).toBe(303);
    expect(detail.headers.get("location")).toBe("/acme/widgets/issues?selected=1");
    const issueMarkup = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(issueMarkup).toContain("A bug");
    // The reply writes Markdown, with a toolbar and a server-rendered preview.
    expect(issueMarkup).toContain("data-markdown-editor");
    expect(issueMarkup).toContain('data-md-action="bold"');
    expect(issueMarkup).toContain('data-md-mode="preview"');
    expect(issueMarkup).toContain('name="body"');

    const cookieFromSession = session.cookie(
      (await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW)) ?? "",
    );
    expect(cookieFromSession).toContain("HttpOnly");
  });

  test("does not sign in with a tampered session cookie", async () => {
    const { app } = await fixture();
    const cookie = "korrekt_session=v1.eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0.x.y.z";
    const home = await app.request("/repositories", { headers: { cookie } });
    expect(await home.text()).toContain("Sign in");
  });
});

describe("leaving the sign-in page", () => {
  test("the sign-in card offers a way back to the homepage", async () => {
    const { app } = await fixture();
    const page = await app.request("/login");
    const markup = await page.text();

    // A sign-in page is reachable from a stale tab or a link to a private page; without
    // an exit, a person who did not mean to sign in is stuck on it.
    expect(markup).toContain('aria-label="Leave sign-in"');
    expect(markup).toContain('href="/"');
    expect(markup).toContain("Cancel and return");
  });

  test("the device page can be cancelled, signed in or not", async () => {
    const { app } = await fixture();
    const anonymous = await (await app.request("/login/device")).text();
    expect(anonymous).toContain("cancel");

    const cookie = await sessionCookie(app, { groups: [] });
    const signedIn = await (await app.request("/login/device", { headers: { cookie } })).text();
    expect(signedIn).toContain('href="/"');
    expect(signedIn).toContain("Cancel");
  });
});
