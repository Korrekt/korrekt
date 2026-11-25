import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { COMMIT, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("team approval rules", () => {
  test("a merge waits for one approval from each named team", async () => {
    const { app, request, store } = await fixture();
    const repo = store.repo("acme/widgets");

    for (const [slug, members] of [
      ["core", ["alice", "bob"]],
      ["security", ["carol"]],
    ] as Array<[string, string[]]>) {
      await store.teams.put(
        {
          id: `acme/${slug}`,
          version: 1,
          group: "acme",
          slug,
          name: slug,
          description: "",
          members,
          maintainers: [],
          createdAt: NOW,
          updatedAt: NOW,
        },
        0,
      );
    }

    await repo.protections.put(
      {
        id: "refs/heads/main",
        version: 1,
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 1,
        dismissStale: false,
        requireUpToDate: true,
        approvalRules: [
          { teams: ["acme/core"], minApprovals: 1 },
          { teams: ["acme/security"], minApprovals: 1 },
        ],
      },
      0,
    );

    await repo.pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    for (const login of ["alice", "bob"]) {
      await repo.reviews.put(
        {
          id: `review-${login}`,
          version: 1,
          pullNumber: 1,
          author: { sub: `user-${login}`, login },
          state: "approved",
          body: "",
          commitId: COMMIT,
          submittedAt: NOW,
        },
        0,
      );
    }

    const blocked = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(blocked.mergeable).toBe(false);
    expect(blocked.message).toContain("@acme/security");
    expect(blocked.requirements).toContainEqual(
      expect.objectContaining({ kind: "team", need: 1, have: 0, satisfied: false }),
    );

    await repo.reviews.put(
      {
        id: "review-carol",
        version: 1,
        pullNumber: 1,
        author: { sub: "user-carol", login: "carol" },
        state: "approved",
        body: "",
        commitId: COMMIT,
        submittedAt: NOW,
      },
      0,
    );

    const ready = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(ready.mergeable).toBe(true);
    expect(ready.message).toBe("Ready to merge");
  });

  // The branch endpoint is a `…/branches/*` wildcard; registered first it swallows
  // `…/branches/:branch/protection` and `gh` reads a 404 for a protected branch.
  test("a protection rule can be read back after it is written", async () => {
    const { request } = await fixture();
    const written = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_pull_request_reviews: { required_approving_review_count: 2 },
        allow_direct_push: false,
      }),
    });
    expect(written.status).toBe(200);

    const read = await request("/api/v3/repos/acme/widgets/branches/main/protection");
    expect(read.status).toBe(200);
    const rule = await json(read);
    expect(rule.required_pull_request_reviews.required_approving_review_count).toBe(2);
    expect(rule.allow_direct_push).toBe(false);

    const branch = await json(await request("/api/v3/repos/acme/widgets/branches/main"));
    expect(branch.protected).toBe(true);
  });

  test("the API refuses a rule that names a team that does not exist", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_pull_request_reviews: {
          required_approving_review_count: 1,
          approval_rules: [{ teams: ["acme/ghosts"], min_approvals: 1 }],
        },
      }),
    });
    expect(response.status).toBe(422);
  });
});

describe("requested reviewers", () => {
  test("a request shows until the reviewer answers it", async () => {
    const { app, request, store } = await fixture();
    const repo = store.repo("acme/widgets");

    await repo.pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const requested = await request("/api/v3/repos/acme/widgets/pulls/1/requested_reviewers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reviewers: ["hubot"] }),
    });
    expect(requested.status).toBe(200);
    const body = await json(requested);
    expect(body.requested_reviewers.map((user: { login: string }) => user.login)).toEqual([
      "hubot",
    ]);

    // The review must come from the requested reviewer, not from the author.
    const hubot = mintToken(
      {
        sub: "user-hubot",
        login: "hubot",
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-hubot",
      },
      "test-secret",
    );
    await app.request("/api/v3/repos/acme/widgets/pulls/1/reviews", {
      method: "POST",
      headers: {
        authorization: `Bearer ${hubot}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ event: "APPROVE", body: "Fine" }),
    });

    const after = await json(await request("/api/v3/repos/acme/widgets/pulls/1"));
    expect(after.requested_reviewers).toEqual([]);
  });

  test("a team request must name a real team", async () => {
    const { request, store } = await fixture();
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const response = await request("/api/v3/repos/acme/widgets/pulls/1/requested_reviewers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ team_reviewers: ["acme/ghosts"] }),
    });
    expect(response.status).toBe(422);
  });
});
