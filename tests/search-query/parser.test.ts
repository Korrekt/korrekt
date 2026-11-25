import { afterEach, describe, expect, test } from "bun:test";
import {
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  resolveLogin,
} from "../../src/lib/search-query";
import { REPO, cleanup } from "./fixtures";

afterEach(cleanup);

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
