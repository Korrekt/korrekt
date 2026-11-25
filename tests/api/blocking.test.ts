import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("blocking a person (0087)", () => {
  /** A second person with their own credential, as the block's other half. */
  function as(login: string): string {
    // Both people get the group's write role: the fixture's repository is acme/widgets, and
    // an issue by someone who cannot write there would fail before the block is involved.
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

  async function people() {
    const built = await fixture();
    for (const login of ["octocat", "dana"]) {
      await built.store.users.put(
        {
          id: login,
          version: 1,
          login,
          createdAt: NOW,
          updatedAt: NOW,
        } as never,
        0,
      );
    }
    return built;
  }

  test("a block is idempotent and answers the two questions GitHub answers", async () => {
    const { app } = await people();
    const blocked = await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(blocked.status).toBe(204);
    const twice = await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(twice.status).toBe(204);

    const isBlocked = await app.request("/api/v3/user/blocks/dana", {
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(isBlocked.status).toBe(204);
    const notBlocked = await app.request("/api/v3/user/blocks/octocat", {
      headers: { authorization: `Bearer ${as("dana")}` },
    });
    expect(notBlocked.status).toBe(404);

    const listed = await json(
      await app.request("/api/v3/user/blocks", {
        headers: { authorization: `Bearer ${as("octocat")}` },
      }),
    );
    expect(listed.map((entry: { login: string }) => entry.login)).toEqual(["dana"]);

    const removed = await app.request("/api/v3/user/blocks/dana", {
      method: "DELETE",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(removed.status).toBe(204);
    expect(
      (
        await app.request("/api/v3/user/blocks/dana", {
          headers: { authorization: `Bearer ${as("octocat")}` },
        })
      ).status,
    ).toBe(404);
  });

  test("a block refuses a follow in either direction and takes the follow with it", async () => {
    const { app } = await people();
    const dana = { authorization: `Bearer ${as("dana")}` };
    // dana follows octocat first; the block has to undo that.
    await app.request("/api/v3/user/following/octocat", { method: "PUT", headers: dana });
    expect((await app.request("/api/v3/user/following/octocat", { headers: dana })).status).toBe(
      204,
    );

    await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });

    // The existing edge is gone.
    expect((await app.request("/api/v3/user/following/octocat", { headers: dana })).status).toBe(
      404,
    );
    // Neither side can follow the other now.
    const blockedFollowing = await app.request("/api/v3/user/following/octocat", {
      method: "PUT",
      headers: dana,
    });
    expect(blockedFollowing.status).toBe(403);
    const blockerFollowing = await app.request("/api/v3/user/following/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(blockerFollowing.status).toBe(403);
  });

  test("a blocked person is out of the blocker's timeline, and only theirs", async () => {
    const { app, store } = await people();
    // dana writes an issue, which the timeline would otherwise carry.
    const issue = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("dana")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "From dana" }),
    });
    expect(issue.status).toBe(201);

    const timeline = async (login: string) =>
      await (
        await app.request("/api/v3/feeds/timeline", {
          headers: { authorization: `Bearer ${as(login)}` },
        })
      ).text();

    expect(await timeline("octocat")).toContain("From dana");

    await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(await timeline("octocat")).not.toContain("From dana");
    // Nobody else's view changes, and the record itself is untouched.
    expect(await timeline("dana")).toContain("From dana");
    expect(await store.repo("acme/widgets").issues.list()).toHaveLength(1);
  });

  test("a person cannot block themselves, and the change is audited", async () => {
    const { app, store } = await people();
    const self = await app.request("/api/v3/user/blocks/octocat", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(self.status).toBe(422);

    const anonymous = await app.request("/api/v3/user/blocks/dana", { method: "PUT" });
    expect(anonymous.status).toBe(401);

    await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    const rows = (await store.audit.list()).filter((row) => row.action === "user.block");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: "", detail: { blocked: true } });
  });
});
