import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import { snippet } from "../src/api/v3/search/shared";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const SHA = "1".repeat(40);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-code-search-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  for (const [key, isPrivate] of [
    ["acme/widgets", false],
    ["secret/hidden", true],
  ] as const) {
    store.repositories.put(
      {
        id: key,
        key,
        description: "",
        private: isPrivate,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      0,
    );
  }

  const blobs = new Map([
    ["public-file", new TextEncoder().encode("const needle = 'public';\n")],
    ["private-file", new TextEncoder().encode("const needle = 'private';\n")],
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
      return { refs: [], defaultBranch: "refs/heads/main" };
    },
    async listTree(_key: string, branch: string) {
      const objectId = branch === "main" ? "public-file" : "private-file";
      return {
        entries: [{ path: "src/needle.ts", kind: "blob" as const, objectId }],
        truncated: false,
      };
    },
    async getObject(_key: string, objectId: string) {
      const data = blobs.get(objectId);
      if (!data) throw new Error("missing");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      keys: () => ["acme/widgets", "secret/hidden"],
    } as never,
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

function request(path: string): Request {
  return new Request(`http://github.localhost${path}`, {
    headers: { authorization: `Bearer ${token()}` },
  });
}

describe("code search", () => {
  test("returns matches from readable repositories only", async () => {
    const api = fixture();
    const response = await api.request(request("/search/code?q=needle"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      total_count: number;
      items: Array<{
        path: string;
        repository: { full_name: string };
        text_matches: Array<{ fragment: string }>;
      }>;
    };
    expect(body.total_count).toBe(1);
    expect(body.items[0]?.repository.full_name).toBe("acme/widgets");
    expect(body.items[0]?.path).toBe("src/needle.ts");
    expect(body.items[0]?.text_matches[0]?.fragment).toContain("public");
  });

  test("honours the repo qualifier and ignores a repo it cannot read", async () => {
    const api = fixture();
    const privateOnly = await api.request(request("/search/code?q=needle+repo:secret/hidden"));
    const privateBody = (await privateOnly.json()) as { total_count: number };
    expect(privateBody.total_count).toBe(0);

    const publicOnly = await api.request(request("/search/code?q=needle+repo:acme/widgets"));
    const publicBody = (await publicOnly.json()) as { total_count: number };
    expect(publicBody.total_count).toBe(1);
  });
});

describe("the snippet window", () => {
  test("is cut on whole words, and the match sits where the indices say", () => {
    const before = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const after = Array.from({ length: 40 }, (_, i) => `tail${i}`).join(" ");
    const text = `${before} needle ${after}`;
    const index = text.indexOf("needle");
    const { text: fragment, start } = snippet(text, index, "needle".length);
    const words = fragment.split(/\s+/);
    expect(words[0] ?? "").toMatch(/^word\d+$/);
    expect(words[words.length - 1] ?? "").toMatch(/^tail\d+$/);
    expect(text.slice(start, start + fragment.length)).toBe(fragment);
    expect(start + fragment.indexOf("needle")).toBe(index);
  });
});
