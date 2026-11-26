import { afterEach, describe, expect, test } from "bun:test";
import { closeLinkedIssues } from "../../src/api/v3/pulls";
import { findReferences } from "../../src/store/links";
import { NOW, cleanup, harness, issue, pull, comment } from "./fixtures";

afterEach(cleanup);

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

  test("a batch of numbers resolves to the metadata a link row needs", async () => {
    const store = await harness();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, ""), 0);
    await repo.pulls.put(pull(2, ""), 0);
    await repo.pulls.put({ ...pull(3, ""), state: "merged" }, 0);
    await repo.pulls.put({ ...pull(4, ""), draft: true }, 0);

    const resolved = await repo.resolveLinks([1, 2, 3, 4, 9]);
    expect(resolved.get(1)).toEqual({ kind: "issue", title: "Issue 1", state: "open" });
    expect(resolved.get(2)).toEqual({ kind: "pull", title: "Pull 2", state: "open" });
    expect(resolved.get(3)).toEqual({ kind: "pull", title: "Pull 3", state: "merged" });
    expect(resolved.get(4)).toEqual({
      kind: "pull",
      title: "Pull 4",
      state: "open",
      draft: true,
    });
    expect(resolved.has(9)).toBe(false);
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
