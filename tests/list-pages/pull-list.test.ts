import { describe, expect, test } from "bun:test";

import { pullListQuery, selectPulls } from "../../src/api/v3/pulls";
import { KEY } from "./fixtures";
import { fixture, pair, pullCases } from "./support";

describe("the pull list page", () => {
  test("answers every filter combination exactly as the scan does", async () => {
    const { request } = await fixture();
    const base = `/api/v3/repos/${KEY}/pulls`;
    for (const query of pullCases()) {
      // Parameters a pull list has never honoured must stay ignored on both paths.
      for (const ignored of ["", "&labels=bug&creator=octocat&assignee=none"]) {
        for (const page of [1, 2, 3, 9]) {
          const path = `${base}?${query}&page=${page}${ignored}`;
          const { paged, scanned: expected, pagedLink, scannedLink } = await pair(request, path);
          expect(paged).toBe(expected);
          expect(pagedLink).toBe(scannedLink);
        }
      }
    }
  }, 120_000);

  test("counts the closed bucket the way the list does, merged included", async () => {
    const { store } = await fixture();
    const repo = store.repo(KEY);
    const all = await repo.pulls.list();
    const closed = selectPulls(all, pullListQuery({ state: "closed" }));
    expect(closed.length).toBe(all.filter((pull) => pull.state !== "open").length);
    expect(await repo.pulls.count?.({ stateNot: "open" })).toBe(closed.length);
  });
});
