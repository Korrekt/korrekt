import { describe, expect, test } from "bun:test";

import { createWebhookDispatcher } from "../../src/webhooks/deliver";
import { NOW, fixture, installCleanup, sessionCookie } from "../api/fixtures";

installCleanup();

/**
 * The group settings form posts through the web tier to the real API, so what this checks
 * is the whole round trip: the checkboxes the page drew, the body the route built, the
 * hook the store ended up with.
 */
async function build() {
  const built = await fixture();
  built.deps.webhooks = createWebhookDispatcher({
    store: built.store,
    publicUrl: "http://github.localhost",
    secretKey: "session-secret",
    allowPrivate: true,
    now: () => NOW,
  });
  const cookie = await sessionCookie(built.app, { groups: ["korrekt:acme:write"] });
  return { ...built, cookie };
}

describe("the group webhook form", () => {
  test("every ticked event reaches the hook, not only the last one", async () => {
    const { app: server, store, cookie } = await build();
    const posted = await server.request("/groups/acme/settings/hooks", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams([
        ["url", "http://127.0.0.1:9/hook"],
        ["secret", "s3cret"],
        ["events", "push"],
        ["events", "issues"],
        ["events", "release"],
      ]).toString(),
      redirect: "manual",
    });
    expect(posted.status).toBe(303);
    expect(posted.headers.get("location")).toBe("/groups/acme/settings#webhooks");

    const hooks = await store.groupWebhooks.list();
    expect(hooks.length).toBe(1);
    expect(hooks[0]?.events).toEqual(["push", "issues", "release"]);
    expect(hooks[0]?.url).toBe("http://127.0.0.1:9/hook");
  });

  test("a form with nothing ticked posts the push default", async () => {
    const { app: server, store, cookie } = await build();
    const posted = await server.request("/groups/acme/settings/hooks", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ url: "http://127.0.0.1:9/hook" }).toString(),
      redirect: "manual",
    });
    expect(posted.status).toBe(303);

    const hooks = await store.groupWebhooks.list();
    expect(hooks[0]?.events).toEqual(["push"]);
  });
});
