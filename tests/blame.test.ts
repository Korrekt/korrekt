import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const C1 = "1".repeat(40);
const C2 = "2".repeat(40);
const T1 = "3".repeat(40);
const T2 = "4".repeat(40);
const B1 = "5".repeat(40);
const B2 = "6".repeat(40);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-blame-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(
    {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "",
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );

  const commits = new Map([
    [
      C1,
      {
        id: C1,
        parentIds: [],
        treeId: T1,
        author: { name: "First", email: "first@example.com", timestamp: NOW - 100 },
        committer: { name: "First", email: "first@example.com", timestamp: NOW - 100 },
        summary: "First",
        body: "",
      },
    ],
    [
      C2,
      {
        id: C2,
        parentIds: [C1],
        treeId: T2,
        author: { name: "Second", email: "second@example.com", timestamp: NOW },
        committer: { name: "Second", email: "second@example.com", timestamp: NOW },
        summary: "Second",
        body: "",
      },
    ],
  ]);
  const blobs = new Map([
    [B1, new TextEncoder().encode("a\nb\nc\n")],
    [B2, new TextEncoder().encode("a\nB\nc\n")],
  ]);

  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        refs: [{ name: "refs/heads/main", objectId: C2 }],
        defaultBranch: "refs/heads/main",
      };
    },
    async listCommits(_key: string, sha: string) {
      const commit = commits.get(sha);
      return { commits: commit ? [commit] : [], nextPageToken: "" };
    },
    async listTree(_key: string, commitId: string) {
      return {
        entries: [
          {
            path: "a.ts",
            kind: "blob" as const,
            objectId: commitId === C2 ? B2 : B1,
          },
        ],
        truncated: false,
      };
    },
    async getObject(_key: string, objectId: string) {
      const data = blobs.get(objectId);
      if (!data) throw new Error("missing blob");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
    async diffCommit() {
      return {
        changes: [
          { path: "a.ts", oldObjectId: B1, newObjectId: B2 },
        ],
        truncated: false,
      };
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {} as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: "secret",
    now: () => NOW,
  };
  return createApiV3(deps);
}

function token(): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:read"],
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    "secret",
  );
}

function request(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://github.localhost${path}`, {
    headers: { authorization: `Bearer ${token()}`, ...headers },
  });
}

describe("blame", () => {
  test("attributes unchanged lines to the older commit", async () => {
    const api = fixture();
    const response = await api.request(
      request("/repos/acme/widgets/blame/main/a.ts"),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      lines: Array<{ line_number: number; content: string; commit_sha: string }>;
      ranges: Array<{ start_line: number; end_line: number }>;
    };
    expect(body.lines.map((line) => line.content)).toEqual(["a", "B", "c"]);
    expect(body.lines[0]?.commit_sha).toBe(C1);
    expect(body.lines[1]?.commit_sha).toBe(C2);
    expect(body.lines[2]?.commit_sha).toBe(C1);
    expect(body.ranges.length).toBe(3);
  });
});

describe("commit diffs", () => {
  test("serves a unified diff for a commit suffix", async () => {
    const api = fixture();
    const response = await api.request(
      request(`/repos/acme/widgets/commits/${C2}.diff`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    const body = await response.text();
    expect(body).toContain("diff --git a/a.ts b/a.ts");
    expect(body).toContain("-b");
    expect(body).toContain("+B");
  });

  test("honours the v3 diff media type on the plain commit URL", async () => {
    const api = fixture();
    const response = await api.request(
      request(`/repos/acme/widgets/commits/${C2}`, {
        accept: "application/vnd.github.v3.diff",
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain("diff --git a/a.ts b/a.ts");
  });

  test("serves a mailbox patch with a subject", async () => {
    const api = fixture();
    const response = await api.request(
      request(`/repos/acme/widgets/commits/${C2}.patch`),
    );
    const body = await response.text();
    expect(body).toContain("From: Second <second@example.com>");
    expect(body).toContain("Subject: [PATCH] Second");
  });
});
