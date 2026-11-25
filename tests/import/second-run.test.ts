import { describe, expect, test } from "bun:test";

import { runImport, type ImportEnroute } from "../../src/import/run";
import { KEY, NOW, SOURCE_REPO } from "./fixtures";
import { AUTHORS, harness, run } from "./support";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("import (0068)", () => {
  test("a changed record on the source does not overwrite the imported one", async () => {
    const h = await harness();
    await run(h);

    const sourceIssue = h.data.issues[0]!;
    sourceIssue.title = "Edited upstream after the import";
    sourceIssue.body = "This must not be written here.";
    sourceIssue.updatedAt = 1_800;

    const second = await run(h);
    const stored = await h.store.repo(KEY).issues.get("1");
    expect(stored?.title).toBe("Closed but not forgotten");
    expect(stored?.body).toBe("Imported with its close time.");
    expect(stored?.updatedAt).toBe(1500);
    expect(second.changed).toContainEqual({ type: "issue", id: "1001" });
    expect(second.tallies.issue.existing).toBe(1);
  });

  test("an unmapped author is reported and no account is invented", async () => {
    const h = await harness();
    const report = await run(h);

    expect(report.unmappedAuthors.find((author) => author.login === "ghost")?.records).toBe(2);
    expect(await h.store.repo(KEY).issues.get("2")).toBeUndefined();
    expect(await h.store.users.get("ghost")).toBeUndefined();
    expect(await h.store.users.get("import")).toBeUndefined();

    const skipped = report.skipped.filter((record) => record.id === "1002" || record.id === "102");
    expect(skipped).toHaveLength(2);
    expect(skipped.every((record) => /no entry in --users/.test(record.reason))).toBe(true);

    const comments = await h.store.repo(KEY).comments.list();
    expect(comments.some((comment) => comment.body.includes("unmapped account"))).toBe(false);
  });

  test("a closed issue keeps its close time", async () => {
    const h = await harness();
    await run(h);
    const issue = await h.store.repo(KEY).issues.get("1");
    expect(issue?.state).toBe("closed");
    expect(issue?.closedAt).toBe(1400);
  });

  test("a pull keeps its head, base and state", async () => {
    const h = await harness();
    await run(h);
    const pull = await h.store.repo(KEY).pulls.get("3");
    expect(pull).toMatchObject({
      state: "merged",
      headRef: "feature/widget",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      mergedAt: 1600,
      closedAt: 1600,
    });
  });

  test("an owner that is an account passes", async () => {
    const h = await harness();
    const report = await run(h);
    expect(report.repository).toBe("created");
    expect(await h.store.repositories.get(KEY)).toBeTruthy();
  });

  test("an owner that is a group passes", async () => {
    const h = await harness();
    await h.store.users.delete("acme");
    await h.store.groups.put(
      {
        id: "acme",
        version: 1,
        key: "acme",
        name: "Acme",
        description: "",
        createdAt: NOW,
        createdBy: { sub: "seed", login: "seed" },
      },
      0,
    );

    const report = await run(h);
    expect(report.repository).toBe("created");
    expect(await h.store.repositories.get(KEY)).toBeTruthy();
  });

  test("an owner that is neither fails before any write, dry run included", async () => {
    const h = await harness();
    await h.store.users.delete("acme");

    for (const dryRun of [false, true]) {
      await expect(run(h, dryRun)).rejects.toThrow(/no account or group named "acme"/);

      expect(await h.store.repositories.get(KEY)).toBeUndefined();
      expect((await h.ledger.entries(SOURCE_REPO)).size).toBe(0);
      const repo = h.store.repo(KEY);
      expect(await repo.labels.size()).toBe(0);
      expect(await repo.issues.size()).toBe(0);
      expect(await repo.pulls.size()).toBe(0);
      expect(await h.store.audit.size()).toBe(0);
      expect(h.enroute.created).toEqual([]);
      expect(h.enroute.fetches).toEqual([]);
    }
  });

  test("a mapped login with no account is reported but does not fail the run", async () => {
    const h = await harness();
    const report = await run(h);

    expect(report.missingAccounts).toEqual(["alice", "bob"]);
    expect(await h.store.users.get("alice")).toBeUndefined();
    expect(await h.store.users.get("bob")).toBeUndefined();
    expect(await h.store.repo(KEY).issues.get("1")).toBeTruthy();
  });

  test("a pre-existing target issue is kept and does not receive the source's comments", async () => {
    const h = await harness();
    await h.store.repo(KEY).issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Already here, written by a person",
        body: "Not the source's issue.",
        state: "open",
        locked: false,
        author: { sub: "local", login: "carol" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: 500,
        updatedAt: 500,
      },
      0,
    );

    const report = await run(h);
    const stored = await h.store.repo(KEY).issues.get("1");
    expect(stored?.title).toBe("Already here, written by a person");
    expect(stored?.author.login).toBe("carol");
    expect(report.preserved).toContainEqual({ type: "issue", id: "1001" });
    expect(report.notes.some((note) => note.includes("issue #1 was not imported"))).toBe(true);

    const comments = await h.store.repo(KEY).comments.list();
    expect(
      comments.some((comment) => comment.subjectType === "issue" && comment.subjectNumber === 1),
    ).toBe(false);
  });

  test("a failed fetch is retried, and a successful one is not repeated", async () => {
    const h = await harness();
    const succeed = h.enroute.fetchFromRemote;
    if (!succeed) throw new Error("the fake Enroute must fetch");
    let attempts = 0;
    const enroute: ImportEnroute = {
      ...h.enroute,
      async fetchFromRemote(input) {
        attempts += 1;
        if (attempts === 1) throw new Error("upstream unavailable");
        return await succeed.call(h.enroute, input);
      },
    };

    const first = await runImport({
      source: h.source,
      store: h.store,
      ledger: h.ledger,
      enroute,
      authors: AUTHORS,
      now: () => NOW,
    });
    expect(first.fetch).toBeUndefined();
    expect(first.failures.some((failure) => failure.type === "repository")).toBe(true);

    const second = await runImport({
      source: h.source,
      store: h.store,
      ledger: h.ledger,
      enroute,
      authors: AUTHORS,
      now: () => NOW,
    });
    expect(attempts).toBe(2);
    expect(second.fetch?.refs).toBe(1);

    // The second fetch wrote the refs ledger row, so a third run must not fetch again.
    const third = await runImport({
      source: h.source,
      store: h.store,
      ledger: h.ledger,
      enroute,
      authors: AUTHORS,
      now: () => NOW,
    });
    expect(attempts).toBe(2);
    expect(third.notes.some((note) => note.includes("not fetched again"))).toBe(true);
  });

  test("repairs a repository a crash left before its ledger row", async () => {
    const h = await harness();
    await h.store.repositories.put(
      {
        id: KEY,
        key: KEY,
        description: "Widgets, imported",
        private: false,
        archived: false,
        defaultBranch: "main",
        createdAt: 900,
        updatedAt: 950,
        createdBy: { sub: "import", login: "import", name: "Import" },
        version: 1,
      },
      0,
    );

    const report = await run(h);
    expect(report.repository).toBe("exists");
    expect(h.enroute.created).toHaveLength(0);
    expect(h.enroute.fetches).toHaveLength(1);
    const entries = await h.ledger.entries(SOURCE_REPO);
    expect(entries.has("repository:acme/widgets")).toBe(true);
    expect(await h.store.repo(KEY).protections.get("refs/heads/main")).toBeTruthy();
  });

  test("an interrupted run resumes: a ledgered issue still gets its missing comments", async () => {
    const h = await harness();
    // Simulate the crash-between-writes a real run can leave: the issue exists and is
    // ledgered, but its comment was never reached.
    h.data.comments.set(1, []);

    await run(h);
    const repo = h.store.repo(KEY);
    expect(await repo.comments.size()).toBe(1); // only the pull's conversation comment

    h.data.comments.set(1, [
      {
        id: "101",
        body: "A real comment",
        createdAt: 1200,
        updatedAt: 1200,
        author: { login: "bob" },
      },
    ]);
    const second = await run(h);
    expect(second.tallies.issue.existing).toBe(1);
    expect(second.tallies.comment.imported).toBe(1);
    expect((await repo.comments.list()).some((comment) => comment.body === "A real comment")).toBe(
      true,
    );
  });
});
