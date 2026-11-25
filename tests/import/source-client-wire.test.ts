import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSourceClient, SourceError, type FetchLike } from "../../src/import/source";
import { dirs } from "./fixtures";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("source client", () => {
  test("reads releases and asks for their assets when the payload omits the list", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      const path = new URL(url).pathname;
      if (path.endsWith("/releases")) {
        return Response.json([
          {
            id: 5,
            tag_name: "v1.0.0",
            name: "One",
            body: "Body",
            target_commitish: "release/1.0",
            draft: true,
            prerelease: false,
            created_at: "2024-01-01T00:00:00Z",
            published_at: null,
            author: { login: "alice" },
          },
          {
            id: 6,
            tag_name: "v0.9.0",
            name: "",
            body: "",
            target_commitish: "main",
            draft: false,
            prerelease: true,
            created_at: "2024-01-01T00:00:00Z",
            author: { login: "bob" },
            assets: [],
          },
        ]);
      }
      if (path.endsWith("/releases/5/assets")) {
        return Response.json([
          {
            id: 9,
            name: "widget.bin",
            size: 12,
            content_type: "application/x-widget",
            browser_download_url: "https://git.example.com/dl/widget.bin",
            download_count: 3,
            created_at: "2024-01-02T00:00:00Z",
          },
        ]);
      }
      return Response.json([]);
    };
    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: fetchImpl,
    });

    const releases = await client.releases();
    expect(releases).toHaveLength(2);
    expect(releases[0]).toMatchObject({
      tagName: "v1.0.0",
      targetCommitish: "release/1.0",
      draft: true,
      assets: [
        {
          id: "9",
          name: "widget.bin",
          size: 12,
          contentType: "application/x-widget",
          downloadUrl: "https://git.example.com/dl/widget.bin",
          downloadCount: 3,
        },
      ],
    });
    // An empty list in the payload is a real "no assets" and costs no request.
    expect(releases[1]?.assets).toEqual([]);
    expect(calls.filter((url) => url.includes("/assets"))).toHaveLength(1);
  });

  test("downloads an asset with the token and reports the bytes it measured", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-import-download-"));
    dirs.push(dir);
    const path = join(dir, "widget.bin");
    let authorization: unknown;
    const fetchImpl: FetchLike = async (_url, init) => {
      authorization = init.headers && (init.headers as Record<string, string>).Authorization;
      return new Response("hello", { headers: { "content-type": "application/x-widget" } });
    };
    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: fetchImpl,
    });

    const result = await client.downloadAsset(
      {
        id: "1",
        name: "widget.bin",
        downloadUrl: "https://git.example.com/dl/widget.bin",
      },
      path,
    );
    expect(result).toEqual({ size: 5, contentType: "application/x-widget" });
    expect(await Bun.file(path).text()).toBe("hello");
    expect(authorization).toBe("token secret");
  });

  test("reports a refused asset with the source's status", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-import-download-"));
    dirs.push(dir);
    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: async () => new Response("forbidden", { status: 403 }),
    });

    const failure = client.downloadAsset(
      { id: "1", name: "widget.bin", downloadUrl: "https://git.example.com/dl/widget.bin" },
      join(dir, "widget.bin"),
    );
    await expect(failure).rejects.toBeInstanceOf(SourceError);
    await expect(failure).rejects.toMatchObject({ status: 403 });
  });

  test("sends the token, asks for both pagination dialects and normalises the answer", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push(url);
      expect(init.headers).toMatchObject({
        Authorization: "token secret",
        Accept: "application/json",
      });
      if (url.includes("/pulls?")) {
        return Response.json([
          {
            id: 7,
            number: 3,
            title: "A pull",
            body: null,
            state: "closed",
            created_at: "2024-01-01T00:00:00Z",
            merged_at: "2024-01-02T00:00:00Z",
            closed_at: "0001-01-01T00:00:00Z",
            user: { login: "bob" },
            labels: [{ name: "bug" }],
            head: { ref: "feature", sha: "a".repeat(40), repo: { full_name: "fork/widgets" } },
            base: { ref: "main", sha: "b".repeat(40) },
            requested_reviewers: [{ login: "alice" }],
          },
        ]);
      }
      return Response.json([]);
    };

    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: fetchImpl,
    });
    const pulls = await client.pulls();

    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      number: 3,
      title: "A pull",
      body: "",
      state: "closed",
      merged: true,
      mergedAt: Math.floor(Date.parse("2024-01-02T00:00:00Z") / 1000),
      headRepo: "fork/widgets",
      headRef: "feature",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      labels: ["bug"],
      requestedReviewers: [{ login: "alice" }],
    });
    // Forgejo's unset time is 0001-01-01T00:00:00Z; it must not become a close time.
    expect(pulls[0]?.closedAt).toBeUndefined();
    const asked = new URL(calls[0]!);
    expect(asked.pathname).toBe("/api/v1/repos/acme/widgets/pulls");
    expect(asked.searchParams.get("state")).toBe("all");
    expect(asked.searchParams.get("limit")).toBe("50");
    expect(asked.searchParams.get("per_page")).toBe("50");
  });
});
