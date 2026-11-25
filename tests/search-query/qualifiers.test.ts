import { afterEach, describe, expect, test } from "bun:test";
import { signIn } from "../sign-in";
import {
  matchesSearchQuery,
  parseSearchQuery,
  type SearchSubject,
} from "../../src/lib/search-query";
import { NOW, REPO, cleanup, fixture } from "./fixtures";

afterEach(cleanup);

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
    const { app, session, store } = fixture();

    const cookie = await signIn({ session, store, now: () => NOW });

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
