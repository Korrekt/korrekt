import { describe, expect, test } from "bun:test";

import { fixture, form } from "./support";

describe("the proposals UI", () => {
  test("the branch list separates proposal branches from the rest", async () => {
    const { app, signedIn } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:write"]);

    const page = await (
      await app.request("/acme/widgets/branches", { headers: { cookie } })
    ).text();

    expect(page).toContain("Proposal branches");
    expect(page).toContain("pr/dana/fix-widgets");
    expect(page).toContain("owned by @dana");
    expect(page).toContain("Draft");
    expect(page).toContain("Pull request #1");
    expect(page).toContain("Other branches");
    expect(page).toContain("main");
  });

  test("the proposal owner and the draft control are on the pull request page", async () => {
    const { app, store, signedIn } = await fixture();
    const dana = await signedIn("dana", ["korrekt:acme:read"]);

    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: dana } })
    ).text();
    expect(page).toContain("owns <code>pr/dana/fix-widgets</code>");
    expect(page).toContain("Mark ready for review");

    const promoted = await app.request("/repos/acme/widgets/proposals/1", {
      ...form({ draft: "0" }),
      headers: { cookie: dana, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(promoted.status).toBe(303);
    expect((await store.repo("acme/widgets").pulls.get("1"))?.draft).toBe(false);

    const after = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: dana } })
    ).text();
    expect(after).toContain("Convert to draft");
  });

  test("a reader who is neither author nor maintainer gets no draft control", async () => {
    const { app, signedIn } = await fixture();
    const alice = await signedIn("alice", ["korrekt:acme:read"]);

    const response = await app.request("/acme/widgets/pulls?selected=1", {
      headers: { cookie: alice },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("owns <code>pr/dana/fix-widgets</code>");
    expect(page).not.toContain("Mark ready for review");
  });

  test("the outside-contributions switch is shown and written through the API", async () => {
    const { app, store, signedIn } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:admin"]);

    const before = await (
      await app.request("/acme/widgets/settings/proposals", { headers: { cookie } })
    ).text();
    expect(before).toContain("Accept proposals from readers without write access");
    expect(before).toContain("checked");

    const saved = await app.request("/repos/acme/widgets/proposals/settings", {
      ...form({}),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/acme/widgets/settings/proposals?status=saved");

    const meta = await store.repositories.get("acme/widgets");
    expect(meta?.acceptOutsideContributions).toBe(false);

    const after = await (
      await app.request("/acme/widgets/settings/proposals?status=saved", {
        headers: { cookie },
      })
    ).text();
    expect(after).toContain("does not delete existing proposal");
    expect(after).not.toContain("checked");
  });
});
