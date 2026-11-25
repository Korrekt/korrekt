import { describe, expect, test } from "bun:test";

import { COMMIT, NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("a request for changes holds the merge (0076)", () => {
  // The author is alice, so the fixture's token (octocat) is a different person and its
  // reviews count — the same rule approvals have.
  async function openPull(store: Awaited<ReturnType<typeof fixture>>["store"]) {
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Held",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-alice", login: "alice" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
  }

  type Request = Awaited<ReturnType<typeof fixture>>["request"];

  async function requireOneApproval(request: Request) {
    const written = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_pull_request_reviews: { required_approving_review_count: 1 },
      }),
    });
    expect(written.status).toBe(200);
  }

  async function requestChanges(request: Request) {
    const response = await request("/api/v3/repos/acme/widgets/pulls/1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "REQUEST_CHANGES", body: "The digest is dropped here." }),
    });
    expect(response.status).toBe(201);
    return (await json(response)) as { id: number };
  }

  test("a hold blocks the merge and a dismissal lifts it", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requireOneApproval(request);
    const review = await requestChanges(request);

    const blocked = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(blocked.mergeable).toBe(false);
    expect(blocked.message).toContain("Changes requested by @octocat");
    expect(blocked.review_decision).toBe("CHANGES_REQUESTED");

    const dismissed = await request(
      `/api/v3/repos/acme/widgets/pulls/1/reviews/${review.id}/dismissals`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Handled in the follow-up commit." }),
      },
    );
    expect(dismissed.status).toBe(200);
    expect((await json(dismissed)).state).toBe("DISMISSED");

    // The dismissal is a review-state mutation, so it lands in the log in the same write
    // (0038), naming who lifted whose hold.
    const audit = await json(await request("/api/v3/orgs/acme/audit-log?action=review.dismiss"));
    expect(audit.total_count).toBe(1);
    expect(audit.audit_log[0]).toMatchObject({
      action: "review.dismiss",
      target: "acme/widgets#1",
      actor: { login: "octocat" },
    });

    // The hold is gone, and what remains is the approval the branch always required.
    const after = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(after.message).not.toContain("Changes requested");
    expect(after.mergeable).toBe(false);
    expect(after.review_decision).toBe("REVIEW_REQUIRED");
  });

  test("the reviewer's own later approval lifts the hold", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requireOneApproval(request);
    await requestChanges(request);

    const approved = await request("/api/v3/repos/acme/widgets/pulls/1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "APPROVE", body: "Fixed." }),
    });
    expect(approved.status).toBe(201);

    const ready = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(ready.mergeable).toBe(true);
    expect(ready.review_decision).toBe("APPROVED");
  });

  test("a dismissal requires a message, so the reviewer learns why the hold was lifted", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requireOneApproval(request);
    const review = await requestChanges(request);

    const refused = await request(
      `/api/v3/repos/acme/widgets/pulls/1/reviews/${review.id}/dismissals`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(refused.status).toBe(422);
  });

  test("where no review is required the hold is shown, not enforced", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requestChanges(request);

    const merge = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(merge.mergeable).toBe(true);
    expect(merge.review_decision).toBe("CHANGES_REQUESTED");

    // The single-pull read answers the same decision, not the record's default.
    const pull = await json(await request("/api/v3/repos/acme/widgets/pulls/1"));
    expect(pull.review_decision).toBe("CHANGES_REQUESTED");
  });
});

describe("project settings", () => {
  async function signIn(app: Awaited<ReturnType<typeof fixture>>["app"]) {
    return sessionCookie(app, { login: "octocat", sub: "user-1", groups: ["korrekt:acme:admin"] });
  }

  async function signInReadOnly(app: Awaited<ReturnType<typeof fixture>>["app"]) {
    return sessionCookie(app, { login: "hubot", sub: "user-2", groups: ["korrekt:acme:read"] });
  }

  test("a reader is neither offered settings nor able to open them", async () => {
    const { app } = await fixture();
    const cookie = await signInReadOnly(app);

    const page = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await page.text()).not.toContain('href="/acme/widgets/settings"');

    // The tab is a courtesy; the address is the boundary, and it refuses the same way
    // whether it was typed or followed from a stale link.
    const direct = await app.request("/acme/widgets/settings/general", { headers: { cookie } });
    expect(direct.status).toBe(403);
  });

  test("the old settings URL points at the general section", async () => {
    const { app } = await fixture();
    const response = await app.request("/acme/widgets/settings", { redirect: "manual" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/settings/general");
  });

  test("general shows the facts and archives the repository", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app);

    const page = await app.request("/acme/widgets/settings/general", {
      headers: { cookie },
    });
    const markup = await page.text();
    expect(markup).toContain("Default branch");
    expect(markup).toContain("main");
    expect(markup).toContain("Archived");

    const saved = await app.request("/acme/widgets/settings", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ description: "Widgets", archived: "1" }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/acme/widgets/settings/general");

    const archived = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await archived.text()).toContain("Archived");
  });

  test("deleting needs the repository name typed out", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app);

    const refused = await app.request("/acme/widgets/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "widgets" }).toString(),
      redirect: "manual",
    });
    expect(refused.status).toBe(422);

    const deleted = await app.request("/acme/widgets/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "acme/widgets" }).toString(),
      redirect: "manual",
    });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/");
  });
});
