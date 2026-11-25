import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("settings and creation forms only offer what exists", () => {
  test("the per-reason boxes follow the stored state, and are disabled while email is off", async () => {
    const { web, signedIn } = fixture({ notificationPrefs: { email: false, events: {} } });
    const cookie = await signedIn();

    const page = await (
      await web.request("/settings/notifications", { headers: { cookie } })
    ).text();
    // An account that never chose shows no opted-in reasons; six checked boxes under
    // an unchecked "Email me" was the contradiction.
    expect(page).toMatch(/<fieldset[^>]*disabled/);
    expect(page).not.toMatch(/name="event_[a-z_]+" value="1" checked/);
    expect(page).toContain("Email me about the events below");
  });

  test("saving with email off keeps the per-reason choices instead of clearing them", async () => {
    const puts: Array<Record<string, unknown>> = [];
    const { web, signedIn } = fixture({
      notificationPrefs: { email: false, events: { merge: true, mention: false } },
      prefsPuts: puts,
    });
    const cookie = await signedIn();

    const response = await web.request("/settings/notifications", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    expect(puts[0]).toMatchObject({
      email: false,
      events: { merge: true, mention: false },
    });
  });

  test("the new-issue picker skips a repository the registry lists and the store lacks", async () => {
    const { web, signedIn } = fixture({
      userRepos: [
        { full_name: "acme/widgets", private: false, permissions: { push: true } },
        { full_name: "hubot/ghost", private: false, permissions: { push: true } },
      ],
    });
    const cookie = await signedIn();

    const page = await (await web.request("/new/issue", { headers: { cookie } })).text();
    expect(page).toContain("acme/widgets");
    // The registry can list a key this store has no record of; opening an issue there
    // is a 404, so it is not offered.
    expect(page).not.toContain("hubot/ghost");
  });
});
