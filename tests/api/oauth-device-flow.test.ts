import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("OAuth device flow", () => {
  test("a device code is pending until a signed-in person approves it", async () => {
    const { app } = await fixture();

    const started = await app.request("/login/device/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: "gh-cli",
        scope: "repo read:org",
      }).toString(),
    });
    expect(started.status).toBe(200);
    const code = await json<{
      device_code: string;
      user_code: string;
      verification_uri: string;
    }>(started);
    expect(code.device_code).toBeTruthy();
    expect(code.user_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(code.verification_uri).toEndWith("/login/device");

    const grant = () =>
      app.request("/login/oauth/access_token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "gh-cli",
          device_code: code.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }).toString(),
      });

    expect(await json(await grant())).toEqual({ error: "authorization_pending" });

    // Sign in and approve, as the person at the verification page would.
    const cookie = await sessionCookie(app);

    // The form posts eight boxes, not the dash-separated string.
    const digits = code.user_code.replace("-", "").split("");
    const boxes = Object.fromEntries(digits.map((char, index) => [`c${index + 1}`, char]));
    const approved = await app.request("/login/device", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(boxes).toString(),
    });
    expect(approved.status).toBe(200);

    const token = await json<{ access_token: string; token_type: string }>(await grant());
    expect(token.token_type).toBe("bearer");

    // The token is a normal access token: it reads /user with the approver's identity.
    const user = await app.request("/api/v3/user", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(user.status).toBe(200);
    expect((await json(user)).login).toBe("octocat");
  });

  test("an unknown code, a wrong user code and a bad grant type all fail closed", async () => {
    const { app } = await fixture();

    const wrongGrant = await app.request("/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ device_code: "x", grant_type: "password" }).toString(),
    });
    expect(await json(wrongGrant)).toEqual({ error: "unsupported_grant_type" });

    const unknown = await app.request("/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        device_code: "nope",
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }).toString(),
    });
    expect(await json(unknown)).toEqual({ error: "invalid_grant" });

    const started = await json<{ user_code: string }>(
      await app.request("/login/device/code", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "",
      }),
    );

    const cookie = await sessionCookie(app, { groups: [] });

    const page = await app.request("/login/device", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ user_code: "ZZZZ-ZZZZ" }).toString(),
    });
    expect(await page.text()).toContain("not waiting for approval");
    void started;
  });

  test("the verification page asks a signed-out visitor to sign in first", async () => {
    const { app } = await fixture();
    const page = await app.request("/login/device");
    expect(page.status).toBe(200);
    const markup = await page.text();
    expect(markup).toContain("Sign in");
    expect(markup).toContain("next=%2Flogin%2Fdevice");
  });
});
