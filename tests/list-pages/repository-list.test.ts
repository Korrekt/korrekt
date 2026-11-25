import { describe, expect, test } from "bun:test";

import { KEY, OTHER, fullReads } from "./fixtures";
import { fixture } from "./support";

describe("the repository list", () => {
  test("counts open issues and pulls instead of listing them", async () => {
    const { request, driver } = await fixture();
    const before = fullReads(driver, "issues") + fullReads(driver, "pulls");
    const response = await request("/api/v3/repositories?per_page=100");
    expect(response.status).toBe(200);
    // Two repositories, neither collection read: the counts answered it.
    expect(fullReads(driver, "issues") + fullReads(driver, "pulls")).toBe(before);

    const body = (await response.json()) as Array<{ full_name: string; open_issues_count: number }>;
    // 45 issues, every third closed: 30 open. Twelve pulls, three merged and three closed:
    // six open. `acme/tools` holds one of each.
    expect(body.map((repo) => [repo.full_name, repo.open_issues_count])).toEqual([
      [KEY, 36],
      [OTHER, 2],
    ]);
  }, 60_000);
});
