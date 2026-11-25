import { afterEach, describe, expect, test } from "bun:test";

import { createApiV3 } from "../src/api/v3";
import { closeLinkedIssues } from "../src/api/v3/pulls";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { findReferences, MAX_REFERENCES_PER_BODY } from "../src/store/links";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import type { CommentRecord, IssueRecord, PullRecord } from "../src/store/types";

const NOW = 1_700_000_000;

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function harness(): Promise<SqlStore> {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());
  return store;
}

function issue(number: number, body: string, version = 1): IssueRecord {
  return {
    id: String(number),
    version,
    number,
    title: `Issue ${number}`,
    body,
    state: "open",
    locked: false,
    author: { sub: "user-1", login: "octocat" },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function pull(number: number, body: string, version = 1): PullRecord {
  return {
    id: String(number),
    version,
    number,
    title: `Pull ${number}`,
    body,
    state: "open",
    draft: false,
    author: { sub: "user-1", login: "octocat" },
    headRef: "feature",
    headSha: "a".repeat(40),
    baseRef: "main",
    baseSha: "b".repeat(40),
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function comment(id: string, subjectNumber: number, body: string, version = 1): CommentRecord {
  return {
    id,
    version,
    subjectType: "issue",
    subjectNumber,
    author: { sub: "user-1", login: "octocat" },
    body,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe("references written in a body", () => {
  test("a number and an owner/repo number are both references", () => {
    expect(findReferences("blocks #2 and acme/widgets#7")).toEqual([
      { number: 2 },
      { scope: "acme/widgets", number: 7 },
    ]);
  });

  test("the same reference twice is recorded once, in the order written", () => {
    expect(findReferences("#4 then #2 then #4 again")).toEqual([{ number: 4 }, { number: 2 }]);
  });

  test("code, headings, entities and URL fragments are not references", () => {
    const body = [
      "## 4 not a reference",
      "`#5` inline code",
      "```",
      "#6 in a fence",
      "```",
      "a &#39; entity",
      "https://example.test/page#8",
    ].join("\n");
    expect(findReferences(body)).toEqual([]);
  });

  test("#0 is not a record, and a body with no references answers nothing", () => {
    expect(findReferences("#0")).toEqual([]);
    expect(findReferences("")).toEqual([]);
  });

  test("one body cannot record without bound", () => {
    const body = Array.from({ length: MAX_REFERENCES_PER_BODY + 10 }, (_, i) => `#${i + 1}`).join(
      " ",
    );
    expect(findReferences(body)).toHaveLength(MAX_REFERENCES_PER_BODY);
  });
});

describe("links are recorded when the text is written (0071)", () => {
  test("a body's references are read back with the records they name", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2"), 0);
    await repo.issues.put(issue(2, ""), 0);
    await repo.pulls.put(pull(3, ""), 0);
    await repo.issues.put(issue(4, "see #2 and #3 and #9"), 0);

    expect(await repo.links(4)).toEqual([
      { scope: "acme/widgets", number: 2, kind: "issue", title: "Issue 2", state: "open" },
      { scope: "acme/widgets", number: 3, kind: "pull", title: "Pull 3", state: "open" },
      // #9 was never created: the row is recorded, and a target that does not exist is not
      // drawn as a link to nothing.
    ]);
  });

  test("an edit replaces exactly what the body said before", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2"), 0);
    await repo.issues.put(issue(2, ""), 0);
    const first = await repo.issues.get("1");
    await repo.issues.put({ ...issue(1, "now blocks #2 only", 2) }, first?.version);

    expect((await repo.links(1)).map((link) => link.number)).toEqual([2]);

    const second = await repo.issues.get("1");
    await repo.issues.put({ ...issue(1, "nothing references anything", 3) }, second?.version);
    expect(await repo.links(1)).toEqual([]);
  });

  test("a comment's references belong to the record it replies to, and leave with the edit", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, ""), 0);
    await repo.issues.put(issue(2, ""), 0);
    await repo.comments.put(comment("c1", 1, "fixed by #2"), 0);

    expect((await repo.links(1)).map((link) => link.number)).toEqual([2]);

    await repo.comments.put(comment("c1", 1, "never mind", 2), 1);
    expect(await repo.links(1)).toEqual([]);
  });

  test("deleting a comment removes the references it contributed", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, ""), 0);
    await repo.issues.put(issue(2, ""), 0);
    await repo.issues.put(issue(3, ""), 0);
    await repo.comments.put(comment("c1", 1, "see #2"), 0);
    await repo.comments.put(comment("c2", 1, "see #3"), 0);
    expect((await repo.links(1)).map((link) => link.number)).toEqual([2, 3]);

    await repo.comments.delete("c2", 1);
    expect((await repo.links(1)).map((link) => link.number)).toEqual([2]);

    await repo.comments.delete("c1", 1);
    expect(await repo.links(1)).toEqual([]);
  });

  test("a record that names itself is not linked to itself", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(7, "as said in #7"), 0);
    expect(await repo.links(7)).toEqual([]);
  });

  test("a pull body records what it references, and another repository keeps its name", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, ""), 0);
    await repo.pulls.put(pull(2, "fixes #1, see also other/repo#4"), 0);

    const links = await repo.links(2);
    expect(links[0]).toEqual({
      scope: "acme/widgets",
      number: 1,
      kind: "issue",
      title: "Issue 1",
      state: "open",
    });
    expect(links[1]).toEqual({ scope: "other/repo", number: 4 });
  });

  test("deleting the record removes the rows it wrote", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2"), 0);
    await repo.issues.put(issue(2, ""), 0);

    await repo.issues.delete("1", 1);
    expect(await repo.links(1)).toEqual([]);
  });
});

describe("the references a record's text made, over the API", () => {
  async function rest(): Promise<{
    api: ReturnType<typeof createApiV3>;
    store: SqlStore;
    token: string;
  }> {
    const store = await harness();
    const token = mintToken(
      {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
      },
      "secret",
    );
    const deps: ApiDeps = {
      enroute: {
        getRepository: async (key: string) => ({
          key,
          defaultBranch: "main",
          refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        }),
      } as unknown as EnrouteClient,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: (key: string) => key === "acme/widgets",
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: "secret",
      now: () => NOW,
    };
    return { api: createApiV3(deps), store, token };
  }

  test("answers the references recorded on the selected record", async () => {
    const { api, store, token } = await rest();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2, see also other/repo#4"), 0);
    await repo.issues.put(issue(2, ""), 0);

    const response = await api.request(`/repos/acme/widgets/issues/1/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { repository: "acme/widgets", number: 2, kind: "issue", title: "Issue 2", state: "open" },
      { repository: "other/repo", number: 4, kind: null, title: null, state: null },
    ]);
  });

  test("a number that is not a record is a 404, not an empty list", async () => {
    const { api, token } = await rest();
    const response = await api.request(`/repos/acme/widgets/issues/9/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(404);
  });
});

describe("closing keywords (0078)", () => {
  test("a keyword marks the reference it introduces, and the list it starts", () => {
    expect(findReferences("Fixes #3")).toEqual([{ number: 3, closes: true }]);
    expect(findReferences("closes: #3, #4 and #5")).toEqual([
      { number: 3, closes: true },
      { number: 4, closes: true },
      { number: 5, closes: true },
    ]);
    expect(findReferences("resolved #3. Also see #4")).toEqual([
      { number: 3, closes: true },
      { number: 4 },
    ]);
  });

  test("a word that merely contains one, or code, does not close", () => {
    expect(findReferences("prefix #3")).toEqual([{ number: 3 }]);
    expect(findReferences("`fixes #3`")).toEqual([]);
    expect(findReferences("fixed the bug, see #3")).toEqual([{ number: 3 }]);
  });

  test("the pull's own text is what the merge reads, not its comments", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.pulls.put(pull(2, "Fixes #3"), 0);
    await repo.comments.put(comment("c1", 2, "fixes #9"), 0);
    expect(await repo.closingLinks(2)).toEqual([3]);
  });

  test("the merge closes an open issue once and leaves a closed one alone", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(3, ""), 0);
    await repo.issues.put({ ...issue(4, ""), state: "closed" }, 0);
    const merged = { ...pull(2, "Fixes #3 and #4"), state: "merged" as const };
    await repo.pulls.put(merged, 0);

    const deps = { store, now: () => NOW, publicUrl: "http://github.localhost" } as never;
    const actor = { sub: "user-1", login: "octocat" };
    expect(await closeLinkedIssues(deps, "acme/widgets", merged, actor)).toBe(1);
    expect((await repo.issues.get("3"))?.state).toBe("closed");
    // The same merge cannot close it twice.
    expect(await closeLinkedIssues(deps, "acme/widgets", merged, actor)).toBe(0);

    const audit = (await store.audit.list()).filter((record) => record.action === "issue.close");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ scope: "acme/widgets", target: "acme/widgets#3" });
  });
});
