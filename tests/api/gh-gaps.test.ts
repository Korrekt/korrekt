import { describe, expect, test } from "bun:test";

import { COMMIT, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("gh gaps: delete, lock, refs, topics, commit search", () => {
  test("deletes an issue and the comments that belonged to it", async () => {
    const { request, store } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Ephemeral" }),
    });
    const issue = await json(created);
    await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "a comment" }),
    });
    expect(await store.repo("acme/widgets").comments.list()).toHaveLength(1);

    const deleted = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);
    expect(await store.repo("acme/widgets").issues.list()).toHaveLength(0);
    expect(await store.repo("acme/widgets").comments.list()).toHaveLength(0);

    const missing = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`);
    expect(missing.status).toBe(404);
  });

  test("locks and unlocks an issue, and locks a pull request through the same route", async () => {
    const { request, store } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Lockable" }),
    });
    const issue = await json(created);

    const locked = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/lock`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locked: true }),
    });
    expect(locked.status).toBe(204);
    const after = await json(await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`));
    expect(after.locked).toBe(true);

    const unlocked = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/lock`, {
      method: "DELETE",
    });
    expect(unlocked.status).toBe(204);

    // A pull request number reached through the issue route, as `gh pr lock` does it.
    await store.repo("acme/widgets").pulls.put(
      {
        id: "p-1",
        version: 1,
        number: 5,
        title: "A pull",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
    const pullLock = await request("/api/v3/repos/acme/widgets/issues/5/lock", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(pullLock.status).toBe(204);
    expect((await store.repo("acme/widgets").pulls.get("p-1"))?.locked).toBe(true);
  });

  test("creates a ref and reports Enroute's refusal as the answer", async () => {
    const { request } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/git/refs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: "feature/widgets", sha: COMMIT }),
    });
    expect(created.status).toBe(201);
    const body = await json(created);
    expect(body.ref).toBe("refs/heads/feature/widgets");
    expect(body.object.sha).toBe(COMMIT);

    const invalid = await request("/api/v3/repos/acme/widgets/git/refs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: "refs/heads/../escape", sha: COMMIT }),
    });
    expect(invalid.status).toBe(422);
  });

  test("stores topics and a homepage, and refuses a bad topic by name", async () => {
    const { request } = await fixture();
    const stored = await request("/api/v3/repos/acme/widgets/topics", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ names: ["Forge", "self-hosted"] }),
    });
    expect(stored.status).toBe(200);
    expect((await json(stored)).names).toEqual(["forge", "self-hosted"]);

    const patched = await request("/api/v3/repos/acme/widgets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ homepage: "https://example.com" }),
    });
    expect(patched.status).toBe(200);
    const repo = await json(patched);
    expect(repo.homepage).toBe("https://example.com");
    expect(repo.topics).toEqual(["forge", "self-hosted"]);

    const refused = await request("/api/v3/repos/acme/widgets/topics", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ names: ["Not A Topic!"] }),
    });
    expect(refused.status).toBe(422);
  });

  test("searches commit messages for gh search commits", async () => {
    const { request } = await fixture();
    const found = await request("/api/v3/search/commits?q=Initial");
    expect(found.status).toBe(200);
    const body = await json(found);
    expect(body.total_count).toBe(1);
    expect(body.items[0].sha).toBe(COMMIT);
    expect(body.items[0].repository.full_name).toBe("acme/widgets");

    const none = await json(await request("/api/v3/search/commits?q=zzzz"));
    expect(none.total_count).toBe(0);
  });
});
