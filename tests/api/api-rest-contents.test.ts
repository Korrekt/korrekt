import { describe, expect, test } from "bun:test";

import { COMMIT, README, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("REST tier 1", () => {
  test("a directory entry carries no size nobody measured", async () => {
    const { request } = await fixture();
    const listing = await json<Array<Record<string, unknown>>>(
      await request("/api/v3/repos/acme/widgets/contents"),
    );
    expect(listing.length).toBeGreaterThan(0);
    for (const entry of listing) expect(entry).not.toHaveProperty("size");
  });

  test("a truncated tree says so in a header on the contents listing", async () => {
    const whole = await fixture();
    const complete = await whole.request("/api/v3/repos/acme/widgets/contents");
    expect(complete.status).toBe(200);
    expect(complete.headers.get("x-korrekt-truncated")).toBeNull();

    const cut = await fixture({ truncatedTree: true });
    const partial = await cut.request("/api/v3/repos/acme/widgets/contents");
    expect(partial.status).toBe(200);
    expect(partial.headers.get("x-korrekt-truncated")).toBe("true");
    // The body is still GitHub's bare array: the fact is in the header, not in the shape.
    expect(Array.isArray(await json(partial))).toBe(true);
  });

  test("one file still comes back as base64 through the contents route", async () => {
    const { request } = await fixture();
    const file = await json(await request("/api/v3/repos/acme/widgets/contents/README.md"));
    expect(file.type).toBe("file");
    expect(file.encoding).toBe("base64");
    expect(file.sha).toBe(README);
    // A blob's size is measured: `GetObject` heads the object before streaming it.
    expect(file.size).toBe(new TextEncoder().encode("# widgets\n").length);
    expect(Uint8Array.fromBase64(file.content)).toEqual(new TextEncoder().encode("# widgets\n"));
  });

  test("writes a file as one commit, and refuses a stale sha", async () => {
    const { request } = await fixture();

    const body = {
      message: "docs: say more",
      content: Uint8Array.from(new TextEncoder().encode("# widgets\nmore\n")).toBase64(),
      sha: README,
    };
    const written = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(written.status).toBe(200);
    const answer = await json(written);
    expect(answer.commit.message).toBe("docs: say more");
    expect(answer.content.path).toBe("README.md");
    expect(answer.content.sha).toBe(README);

    const stale = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, sha: "f".repeat(40) }),
    });
    expect(stale.status).toBe(409);
    expect((await json(stale)).message).toContain("changed since it was read");
  });

  test("a protected branch refuses a direct edit", async () => {
    const { request, store } = await fixture();
    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const response = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: say more",
        content: Uint8Array.from(new TextEncoder().encode("x\n")).toBase64(),
        sha: README,
      }),
    });
    expect(response.status).toBe(409);
    expect((await json(response)).message).toContain("protected");
  });

  test("renames a file in one commit, and refuses a rename of something gone", async () => {
    const { request } = await fixture();

    const renamed = await request("/api/v3/repos/acme/widgets/contents/NOTES.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: rename the readme",
        content: Uint8Array.from(new TextEncoder().encode("# widgets\n")).toBase64(),
        sha: README,
        previous_path: "README.md",
      }),
    });
    expect(renamed.status).toBe(200);
    const answer = await json(renamed);
    expect(answer.content.path).toBe("NOTES.md");
    expect(answer.commit.message).toBe("docs: rename the readme");

    // The blob named belongs to a path that is no longer there, which is a conflict and
    // not a silent creation.
    const gone = await request("/api/v3/repos/acme/widgets/contents/NOTES.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: rename",
        content: Uint8Array.from(new TextEncoder().encode("x\n")).toBase64(),
        sha: README,
        previous_path: "MISSING.md",
      }),
    });
    expect(gone.status).toBe(409);

    const directory = await request("/api/v3/repos/acme/widgets/contents/NOTES.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: rename",
        content: Uint8Array.from(new TextEncoder().encode("x\n")).toBase64(),
        previous_path: "src",
      }),
    });
    expect(directory.status).toBe(422);
    expect((await json(directory)).message).toContain("directory");
  });

  test("deletes a file as one commit, but only with the blob that was read", async () => {
    const { request } = await fixture();

    const noSha = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "docs: drop the readme" }),
    });
    expect(noSha.status).toBe(422);

    const stale = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: drop the readme",
        sha: "f".repeat(40),
      }),
    });
    expect(stale.status).toBe(409);

    const deleted = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "docs: drop the readme", sha: README }),
    });
    expect(deleted.status).toBe(200);
    const answer = await json(deleted);
    expect(answer.content).toBeNull();
    expect(answer.commit.message).toBe("docs: drop the readme");
  });

  test("commits an upload as one commit, and rejects a doubled path", async () => {
    const { request } = await fixture();
    const file = (path: string) => ({
      path,
      content: Uint8Array.from(new TextEncoder().encode(`${path}\n`)).toBase64(),
    });

    const uploaded = await request("/api/v3/repos/acme/widgets/contents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "feat: add diagrams",
        files: [file("docs/a.png"), file("docs/b.png")],
      }),
    });
    expect(uploaded.status).toBe(201);
    const answer = await json(uploaded);
    expect(answer.files).toEqual([{ path: "docs/a.png" }, { path: "docs/b.png" }]);
    expect(answer.commit.message).toBe("feat: add diagrams");

    const doubled = await request("/api/v3/repos/acme/widgets/contents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "feat: add",
        files: [file("a.png"), file("a.png")],
      }),
    });
    expect(doubled.status).toBe(422);
    expect((await json(doubled)).message).toContain("Two files are named a.png");

    const empty = await request("/api/v3/repos/acme/widgets/contents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "feat: add", files: [] }),
    });
    expect(empty.status).toBe(422);
  });

  test("serves branches, refs, trees, commits and compare", async () => {
    const { request } = await fixture();

    const branches = await request("/api/v3/repos/acme/widgets/branches");
    expect((await json(branches))[0].name).toBe("main");

    const ref = await request("/api/v3/repos/acme/widgets/git/refs/heads/main");
    expect((await json(ref)).ref).toBe("refs/heads/main");

    const tree = await request("/api/v3/repos/acme/widgets/git/trees/main?recursive=1");
    expect((await json(tree)).tree.map((entry: { path: string }) => entry.path)).toEqual([
      "README.md",
      "src",
      "src/index.ts",
    ]);

    const commits = await request("/api/v3/repos/acme/widgets/commits");
    expect((await json(commits))[0].sha).toBe(COMMIT);

    const compare = await request("/api/v3/repos/acme/widgets/compare/main...main");
    expect((await json(compare)).status).toBe("identical");
  });

  test("lists only repositories the caller may read", async () => {
    const { request } = await fixture();
    const list = await request("/api/v3/user/repos");
    expect(list.status).toBe(200);
    // acme/widgets is public, so it is visible to any authenticated caller.
    expect((await json(list))[0].full_name).toBe("acme/widgets");
  });

  test("answers 404 for a repository Enroute does not know", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/missing");
    expect(response.status).toBe(404);
  });
});
