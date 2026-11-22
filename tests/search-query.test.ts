import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import { createSessionService } from "../src/auth/session";
import {
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  resolveLogin,
  type SearchSubject,
} from "../src/lib/search-query";

const NOW = 1_700_000_000;
const REPO = "acme/widgets";
// .scratch/ is gitignored; tests must not leave state in the world outside the repo.
const SCRATCH = join(import.meta.dir, "..", ".scratch");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("search query parser", () => {
  test("keeps a quoted phrase whole and reads a quoted qualifier value", () => {
    const query = parseSearchQuery('label:"good first issue" "broken diff"');
    expect(query.terms).toEqual(["broken diff"]);
    expect(query.clauses).toEqual([
      { qualifier: "label", value: "good first issue", negated: false },
    ]);
  });

  test("a colon inside quotes is text, not a qualifier", () => {
    const query = parseSearchQuery('"label:bug"');
    expect(query.clauses).toEqual([]);
    expect(query.terms).toEqual(["label:bug"]);
  });

  test("reads the negative forms", () => {
    const query = parseSearchQuery("-label:bug no:assignee -is:merged");
    expect(queryValues(query, "label")).toEqual({ positive: [], negative: ["bug"] });
    expect(queryValues(query, "assignee")).toEqual({ positive: [], negative: [""] });
    expect(queryValues(query, "is")).toEqual({ positive: [], negative: ["merged"] });
  });

  test("an unknown qualifier stays literal free text", () => {
    const query = parseSearchQuery("foo:bar needle");
    expect(query.clauses).toEqual([]);
    expect(query.terms).toEqual(["foo:bar", "needle"]);
  });

  test("parses sort fields and directions", () => {
    expect(parseSearchQuery("sort:created-asc").sort).toEqual({
      field: "created",
      direction: "asc",
    });
    expect(parseSearchQuery("-sort:updated").sort).toEqual({
      field: "updated",
      direction: "asc",
    });
    expect(parseSearchQuery("sort:comments").sort).toEqual({
      field: "comments",
      direction: "desc",
    });
    expect(parseSearchQuery("sort:banana").sort).toBeNull();
  });

  test("resolves @me against the viewer, and never invents one", () => {
    expect(resolveLogin("@me", "Octocat")).toBe("Octocat");
    expect(resolveLogin("@me", null)).toBeUndefined();
    expect(resolveLogin("@hubot", "octocat")).toBe("hubot");
  });

  test("a known qualifier that cannot be satisfied does not match everything", () => {
    const subject = {
      kind: "issue" as const,
      repo: REPO,
      title: "Broken diff",
      body: "",
      comments: [],
      state: "open",
      author: "hubot",
      assignees: ["hubot"],
      labels: ["bug"],
      mentions: [],
    };

    expect(matchesSearchQuery(parseSearchQuery("assignee:octocat"), subject)).toBe(false);
    expect(matchesSearchQuery(parseSearchQuery("assignee:nobody"), subject)).toBe(false);
    expect(matchesSearchQuery(parseSearchQuery("-assignee:nobody"), subject)).toBe(true);
    expect(matchesSearchQuery(parseSearchQuery("assignee:@me"), subject, { viewer: "hubot" })).toBe(
      true,
    );
    expect(matchesSearchQuery(parseSearchQuery("assignee:@me"), subject)).toBe(false);
  });

  test("a subject that does not model a field cannot answer its qualifier", () => {
    const repository = {
      kind: "repository" as const,
      repo: REPO,
      title: REPO,
      body: "Widgets",
      topics: [],
    };
    expect(matchesSearchQuery(parseSearchQuery("label:bug"), repository)).toBe(false);
    // Negating a qualifier the subject cannot answer must not become "match everything".
    expect(matchesSearchQuery(parseSearchQuery("-label:bug"), repository)).toBe(false);
    expect(matchesSearchQuery(parseSearchQuery("widgets"), repository)).toBe(true);
    expect(matchesSearchQuery(parseSearchQuery("in:readme widgets"), repository)).toBe(false);
  });

  test("every free-text term must appear", () => {
    const subject = {
      kind: "issue" as const,
      title: "Broken diff",
      body: "The renderer drops colours",
      comments: [],
    };
    expect(matchesSearchQuery(parseSearchQuery("broken colours"), subject)).toBe(true);
    expect(matchesSearchQuery(parseSearchQuery("broken missing"), subject)).toBe(false);
    expect(matchesSearchQuery(parseSearchQuery("in:body broken"), subject)).toBe(false);
  });
});

function fakeEnroute(): EnrouteClient {
  return {
    async getRepository(key: string) {
      if (key !== REPO) throw new EnrouteError(5, "no such repository");
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
  } as unknown as EnrouteClient;
}

function fixture() {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "search-query-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(
    {
      id: REPO,
      key: REPO,
      description: "Widgets, bolts and nuts",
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

  const repo = store.repo(REPO);
  repo.milestones.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "v1",
      description: "",
      state: "open",
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  repo.issues.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Assigned bug",
      body: "The diff is broken",
      state: "open",
      locked: false,
      author: { sub: "user-2", login: "hubot" },
      assignees: ["octocat"],
      labels: ["bug"],
      milestone: 1,
      commentCount: 1,
      createdAt: NOW,
      updatedAt: NOW + 10,
    },
    0,
  );
  repo.issues.put(
    {
      id: "2",
      version: 1,
      number: 2,
      title: "Unassigned chore",
      body: "Routine cleanup",
      state: "open",
      locked: false,
      author: { sub: "user-1", login: "octocat" },
      assignees: [],
      labels: ["chore"],
      commentCount: 0,
      createdAt: NOW,
      updatedAt: NOW + 5,
    },
    0,
  );
  repo.comments.put(
    {
      id: "1",
      version: 1,
      subjectType: "issue",
      subjectNumber: 1,
      author: { sub: "user-2", login: "hubot" },
      body: "@octocat can you look?",
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  repo.pulls.put(
    {
      id: "3",
      version: 1,
      number: 3,
      title: "Change the diff",
      body: "Rendered output",
      state: "open",
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      requestedReviewers: ["hubot"],
      createdAt: NOW,
      updatedAt: NOW + 20,
    },
    0,
  );

  const deps: ApiDeps = {
    enroute: fakeEnroute(),
    store,
    registry: {
      ready: () => true,
      has: (key: string) => key === REPO,
      keys: () => [REPO],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: true,
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      name: "Octo Cat",
      email: "octocat@example.com",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-1",
    },
    "test-secret",
  );

  const request = (path: string) =>
    app.request(path, { headers: { authorization: `Bearer ${token}` } });

  const search = async (type: "issues" | "repositories", q: string) => {
    const response = await request(`/api/v3/search/${type}?q=${encodeURIComponent(q)}&per_page=50`);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      total_count: number;
      items: Array<{ number?: number; full_name?: string }>;
    };
  };

  return { app, request, store, search };
}

describe("REST search qualifiers", () => {
  test("assignee: keeps the assigned rows and an impossible one keeps none", async () => {
    const { search } = fixture();

    const assigned = await search("issues", "assignee:octocat is:issue");
    expect(assigned.total_count).toBe(1);
    expect(assigned.items.map((item) => item.number)).toEqual([1]);

    const impossible = await search("issues", "assignee:nobody");
    expect(impossible.total_count).toBe(0);
    expect(impossible.items).toEqual([]);

    const negated = await search("issues", "-assignee:octocat is:issue");
    expect(negated.items.map((item) => item.number)).toEqual([2]);
  });

  test("author:, label:, milestone:, mentions: and review-requested: read the projection", async () => {
    const { search } = fixture();

    expect(
      (await search("issues", "author:octocat is:pr")).items.map((item) => item.number),
    ).toEqual([3]);
    expect((await search("issues", "label:bug")).items.map((item) => item.number)).toEqual([1]);
    expect((await search("issues", "milestone:v1")).items.map((item) => item.number)).toEqual([1]);
    expect((await search("issues", "mentions:octocat")).items.map((item) => item.number)).toEqual([
      1,
    ]);
    expect((await search("issues", "mentions:@me")).items.map((item) => item.number)).toEqual([1]);
    expect(
      (await search("issues", "review-requested:hubot is:pr")).items.map((item) => item.number),
    ).toEqual([3]);
  });

  test("free text honours in: and sort:, and an unknown qualifier stays text", async () => {
    const { search } = fixture();

    expect((await search("issues", "diff in:title")).items.map((item) => item.number)).toEqual([3]);
    expect(
      (await search("issues", "is:issue sort:updated-asc")).items.map((item) => item.number),
    ).toEqual([2, 1]);
    expect((await search("issues", "foo:bar")).total_count).toBe(0);
  });

  test("repository search uses the same parser", async () => {
    const { search } = fixture();

    expect((await search("repositories", "widgets")).items.map((item) => item.full_name)).toEqual([
      REPO,
    ]);
    expect((await search("repositories", "assignee:nobody")).total_count).toBe(0);
    expect((await search("repositories", "repo:acme/widgets")).total_count).toBe(1);
  });

  test("the dashboard filters with the same parser", async () => {
    const { app } = fixture();

    const login = await app.request("/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        login: "octocat",
        sub: "user-1",
        groups: "korrekt:acme:write",
      }).toString(),
      redirect: "manual",
    });
    expect(login.status).toBe(303);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const assigned = await (
      await app.request("/issues?q=assignee:octocat", { headers: { cookie } })
    ).text();
    expect(assigned).toContain("Assigned bug");
    expect(assigned).not.toContain("Unassigned chore");

    const nothing = await (
      await app.request("/issues?q=assignee:nobody", { headers: { cookie } })
    ).text();
    expect(nothing).not.toContain("Assigned bug");
    expect(nothing).not.toContain("Unassigned chore");

    const review = await (
      await app.request("/pulls?q=review-requested:hubot", { headers: { cookie } })
    ).text();
    expect(review).toContain("Change the diff");
  });

  // `topic:` is the qualifier `gh search repos --topic` and the web search box send, and it
  // was unknown, which turned it into free text and matched nothing.
  test("topic: narrows repository search, and an unanswerable topic matches nothing", () => {
    const only = parseSearchQuery("topic:forge");
    const forgeable: SearchSubject = {
      kind: "repository",
      repo: "acme/widgets",
      title: "acme/widgets",
      topics: ["forge", "git"],
    };
    const unlabelled: SearchSubject = {
      kind: "repository",
      repo: "acme/api",
      title: "acme/api",
      topics: [],
    };

    expect(matchesSearchQuery(only, forgeable)).toBe(true);
    expect(matchesSearchQuery(only, unlabelled)).toBe(false);
    expect(matchesSearchQuery(parseSearchQuery("-topic:forge"), forgeable)).toBe(false);
    expect(matchesSearchQuery(parseSearchQuery("topic:forge"), unlabelled)).toBe(false);
    // A subject that cannot answer topics at all (an issue) never matches the qualifier.
    expect(
      matchesSearchQuery(only, { kind: "issue", repo: "acme/widgets", title: "x", body: "" }),
    ).toBe(false);
  });
});
