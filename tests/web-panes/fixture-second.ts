import { OTHER_ISSUE, REPO, jsonResponse } from "./fixtures";
import type { FixtureOptions } from "./fixtures";

/**
 * The second repository, for the console that spans them (0112). It is read through the
 * same API paths as the first — the repository document, the record, its thread, its facts
 * and its files — so the fixture answers them and nothing else: a path a test does not
 * select is a 404, which is what "this repository has nothing" looks like.
 */
export function secondRepoStub(url: URL, options: FixtureOptions): Response | undefined {
  if (!url.pathname.startsWith("/repos/other/lib")) return undefined;
  if (url.pathname === "/repos/other/lib") {
    return jsonResponse({ ...REPO, id: 2, name: "lib", full_name: "other/lib" });
  }
  if (url.pathname === "/repos/other/lib/issues") return jsonResponse(options.otherIssues ?? []);
  const record = /^\/repos\/other\/lib\/issues\/(\d+)$/.exec(url.pathname);
  if (record) return jsonResponse(options.otherIssue ?? OTHER_ISSUE);
  if (/^\/repos\/other\/lib\/issues\/\d+\/dependencies$/.test(url.pathname)) {
    return jsonResponse({ blocked_by: [], blocking: [] });
  }
  if (/^\/repos\/other\/lib\/issues\/\d+\/[a-z]+$/.test(url.pathname)) return jsonResponse([]);
  if (url.pathname === "/repos/other/lib/labels") return jsonResponse([]);
  if (url.pathname === "/repos/other/lib/assignees") return jsonResponse([]);
  return jsonResponse({ message: "Not Found" }, 404);
}
