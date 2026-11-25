import { describe, expect, test } from "bun:test";

import { issueListQuery, selectIssues } from "../../src/api/v3/issues";
import { filterInSql } from "../../src/store/sql-collection";
import { KEY, fullReads } from "./fixtures";
import { fixture, issueCases, pair } from "./support";

describe("the issue list page", () => {
  test("answers every filter combination exactly as the scan does", async () => {
    const { request } = await fixture();
    const base = `/api/v3/repos/${KEY}/issues`;
    for (const query of issueCases()) {
      for (const page of [1, 2, 6, 9]) {
        const path = `${base}?${query}&page=${page}`;
        const { paged, scanned: expected, pagedLink, scannedLink } = await pair(request, path);
        expect(paged).toBe(expected);
        expect(pagedLink).toBe(scannedLink);
      }
    }
  }, 120_000);

  test("orders by every sort key, both directions, as the scan does", async () => {
    const { request } = await fixture();
    const base = `/api/v3/repos/${KEY}/issues`;
    for (const sort of ["created", "updated", "comments", "unknown"]) {
      for (const direction of ["asc", "desc"]) {
        for (const extra of ["", "&state=all", "&creator=octocat&labels=bug"]) {
          const path = `${base}?sort=${sort}&direction=${direction}&per_page=9&page=2${extra}`;
          const { paged, scanned: expected, pagedLink, scannedLink } = await pair(request, path);
          expect(paged).toBe(expected);
          expect(pagedLink).toBe(scannedLink);
        }
      }
    }
  }, 60_000);

  test("renders the comment and milestone counts the records hold", async () => {
    const { request, store } = await fixture();
    const repo = store.repo(KEY);
    const response = await request(`/api/v3/repos/${KEY}/issues?state=all&per_page=100`);
    const body = (await response.json()) as Array<{
      number: number;
      comments: number;
      milestone: { number: number; open_issues: number; closed_issues: number } | null;
    }>;

    const comments = await repo.comments.list();
    const issues = await repo.issues.list();
    for (const item of body) {
      expect(item.comments).toBe(
        comments.filter(
          (comment) => comment.subjectType === "issue" && comment.subjectNumber === item.number,
        ).length,
      );
      if (item.milestone) {
        const assigned = issues.filter((issue) => issue.milestone === item.milestone?.number);
        expect(item.milestone.open_issues).toBe(
          assigned.filter((issue) => issue.state === "open").length,
        );
        expect(item.milestone.closed_issues).toBe(
          assigned.filter((issue) => issue.state === "closed").length,
        );
      }
    }

    // The grouped query the route actually reads, per subject and for the whole page.
    const counted = await repo.commentCounts?.(
      "issue",
      body.map((item) => item.number),
    );
    for (const item of body) {
      expect(counted?.get(item.number) ?? 0).toBe(item.comments);
    }
  }, 60_000);

  test("count and page describe the same filtered set", async () => {
    const { store, request } = await fixture();
    const repo = store.repo(KEY);
    const all = await repo.issues.list();
    for (const query of issueCases()) {
      const parsed = issueListQuery(Object.fromEntries(new URLSearchParams(query)));
      const expected = selectIssues(all, parsed);
      expect(await repo.issues.count?.(parsed.filter)).toBe(expected.length);

      // The Link header pages through the same set, whichever page was asked for.
      const first = await request(`/api/v3/repos/${KEY}/issues?${query}&page=1`);
      const link = first.headers.get("link") ?? "";
      const last = /page=(\d+)>; rel="last"/.exec(link);
      const pages = Math.max(1, Math.ceil(expected.length / 7));
      expect(Number(last?.[1] ?? 1)).toBe(pages);
    }
  }, 60_000);

  test("a filter SQL cannot express still scans, and still answers", async () => {
    const { request, driver } = await fixture();

    const before = fullReads(driver, "issues");
    const plain = await request(`/api/v3/repos/${KEY}/issues?labels=bug&per_page=5`);
    expect(plain.status).toBe(200);
    // The expressible query was answered by the page, not by a read of the collection.
    expect(fullReads(driver, "issues")).toBe(before);

    // `NOCASE` cannot fold a non-ASCII letter, so this one must not reach the page.
    const folded = await request(`/api/v3/repos/${KEY}/issues?state=all&labels=büg&per_page=5`);
    expect(folded.status).toBe(200);
    expect(fullReads(driver, "issues")).toBeGreaterThan(before);
    expect(await folded.json()).toHaveLength(2);

    // An unknown parameter keeps the scan, because the route cannot know what it means.
    const scanBefore = fullReads(driver, "issues");
    await request(`/api/v3/repos/${KEY}/issues?state=all&per_page=5&q=needle`);
    expect(fullReads(driver, "issues")).toBeGreaterThan(scanBefore);
  }, 60_000);

  test("knows which filters SQL can express", () => {
    expect(filterInSql({})).toBe(true);
    expect(filterInSql({ labels: ["bug", "ui"] })).toBe(true);
    expect(filterInSql({ labels: ["büg"] })).toBe(false);
    expect(issueListQuery({ q: "needle" }).expressible).toBe(false);
    expect(issueListQuery({ milestone: "one" }).expressible).toBe(false);
    expect(issueListQuery({ state: "all", labels: "bug", milestone: "none" }).expressible).toBe(
      true,
    );
  });
});
