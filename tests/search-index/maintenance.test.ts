import { afterEach, describe, expect, test } from "bun:test";
import { NOW, REPO, cleanup, harness, createIssue } from "./fixtures";

afterEach(cleanup);

describe("the issue search index is maintained with the mutation", () => {
  test("a created issue is searchable immediately", async () => {
    const { store, request, search } = await harness();
    await createIssue(request, { title: "Scheduler wobbles", body: "The needle is here" });

    // A fresh store has nothing to derive, so the migration marks it complete and the
    // index — not the scan — is what the route uses.
    const candidates = await store.searchIssueCandidates({
      terms: ["needle"],
      fields: ["title", "body", "comment"],
    });
    expect(candidates?.get(REPO)?.issues.has("1")).toBe(true);

    const found = await search("needle");
    expect(found.items.map((item) => item.number)).toEqual([1]);
    // A substring, not a word prefix: the scan used `includes`, and the trigram index
    // is what keeps that answer.
    expect((await search("eedl")).items.map((item) => item.number)).toEqual([1]);
  });

  test("an edited issue stops matching its old words and matches its new ones", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Scheduler wobbles", body: "needle" });

    const edited = await request(`/repos/${REPO}/issues/${number}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "now it is a thimble" }),
    });
    expect(edited.status).toBe(200);

    expect((await search("needle")).total_count).toBe(0);
    expect((await search("thimble")).items.map((item) => item.number)).toEqual([number]);
  });

  test("a deleted issue is unsearchable immediately", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Gone soon", body: "needle" });
    expect((await search("needle")).total_count).toBe(1);

    const removed = await request(`/repos/${REPO}/issues/${number}`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect((await search("needle")).total_count).toBe(0);
  });

  test("a created, edited and deleted comment follows the same rule", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Discussion", body: "widget" });

    const commented = await request(`/repos/${REPO}/issues/${number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: "a comment about zephyrs" }),
    });
    expect(commented.status).toBe(201);
    const comment = (await commented.json()) as { id: number };
    expect((await search("zephyr")).items.map((item) => item.number)).toEqual([number]);

    const edited = await request(`/repos/${REPO}/issues/comments/${comment.id}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "the quokka took over" }),
    });
    expect(edited.status).toBe(200);
    expect((await search("zephyr")).total_count).toBe(0);
    expect((await search("quokka")).items.map((item) => item.number)).toEqual([number]);

    const removed = await request(`/repos/${REPO}/issues/comments/${comment.id}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect((await search("quokka")).total_count).toBe(0);
  });

  test("every term must appear, even in different fields", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "alpha", body: "beta" });

    expect((await search("alpha beta")).items.map((item) => item.number)).toEqual([number]);
    expect((await search("alpha gamma")).total_count).toBe(0);
  });

  test("a term too short for the index falls back to the scan", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Scheduler wobbles", body: "needle" });

    // Two characters cannot be a trigram, so the candidate filter refuses and the
    // matcher's own substring rule answers.
    expect((await search("ee")).items.map((item) => item.number)).toEqual([number]);
  });

  test("qualifiers still decide, and in: narrows the indexed fields", async () => {
    const { request, search } = await harness();
    const titled = await request(`/repos/${REPO}/issues`, {
      method: "POST",
      body: JSON.stringify({ title: "needle in the title", body: "unrelated", labels: ["bug"] }),
    });
    expect(titled.status).toBe(201);
    const bodied = await request(`/repos/${REPO}/issues`, {
      method: "POST",
      body: JSON.stringify({
        title: "unrelated",
        body: "the needle is in the body",
        labels: ["chore"],
      }),
    });
    expect(bodied.status).toBe(201);
    const first = ((await titled.json()) as { number: number }).number;
    const second = ((await bodied.json()) as { number: number }).number;

    expect((await search("needle in:title")).items.map((item) => item.number)).toEqual([first]);
    // The index's scope filter is exact; a differently-cased `repo:` must still match
    // the way `repoAllowed` always compared it.
    expect((await search("needle repo:ACME/WIDGETS")).items.length).toBe(2);
    expect((await search("needle in:body")).items.map((item) => item.number)).toEqual([second]);
    expect((await search("needle label:bug")).items.map((item) => item.number)).toEqual([first]);
    expect((await search("needle -label:bug")).items.map((item) => item.number)).toEqual([second]);
    // An `in:` the matcher cannot read matches nothing rather than everything.
    expect((await search("needle in:readme")).total_count).toBe(0);
  });

  test("mentions: still excludes the viewer's own words when the index supplies them", async () => {
    const { store, request, search } = await harness();
    const number = await createIssue(request, { title: "Discussion", body: "the needle" });
    await store.repo(REPO).comments.put(
      {
        id: "comment-1",
        version: 1,
        subjectType: "issue",
        subjectNumber: number,
        author: { sub: "user-2", login: "hubot" },
        body: "@octocat please look",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    expect((await search("needle mentions:octocat")).items.map((item) => item.number)).toEqual([
      number,
    ]);
  });
});
