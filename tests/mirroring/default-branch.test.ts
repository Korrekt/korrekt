import { afterEach, describe, expect, test } from "bun:test";
import type { RefFetchOutcome } from "../../src/enroute/api/client";
import { cleanup, harness, json, CONFIGURE } from "./fixtures";

afterEach(cleanup);

async function withMirror() {
  const h = await harness();
  await h.request("/api/v3/repos/acme/widgets/mirror", {
    method: "PUT",
    body: JSON.stringify(CONFIGURE),
  });
  return h;
}

/** The object id is a placeholder: the fixture only ever compares ref names. */
function updated(...refs: string[]): RefFetchOutcome[] {
  return refs.map((ref) => ({
    ref,
    status: "STATUS_UPDATED" as const,
    newObjectId: "a".repeat(40),
  }));
}

describe("a mirror's default branch (D44, 0058)", () => {
  // An upstream that calls its only branch `develop`: a repository with one branch has that
  // branch as its default, so adopting it is a fact about the upstream rather than a guess.
  test("a single fetched branch is adopted, and Enroute's HEAD moves with it", async () => {
    const { request, setFetch, store, mirror, enrouteDefaultBranch } = await withMirror();

    setFetch(async () => updated("refs/heads/develop"));

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.outcome.default_branch).toBe("develop");
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("develop");
    // Adopting in the record alone leaves `git clone` reading a HEAD that points nowhere, so
    // Enroute is created again with the branch the fetch brought.
    expect(enrouteDefaultBranch()).toBe("refs/heads/develop");

    // Nothing is broken about the run itself: no error, and no growing failure count.
    expect((await mirror())?.lastRun?.error).toBeUndefined();
    expect(body.consecutive_failures).toBe(0);
  });

  // Several branches and no `main`/`master`: there is no fact to settle the default with, and
  // this Enroute version cannot move HEAD after creation. The fetch still succeeded, so the
  // run says why the clone is empty instead of failing or looking current.
  test("an ambiguous default leaves the record alone and records why the clone is empty", async () => {
    const { request, setFetch, store, mirror, enrouteDefaultBranch } = await withMirror();

    setFetch(async () => updated("refs/heads/develop", "refs/heads/release"));

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);

    const body = await json(response);
    // The refs landed, which is real progress, so the outcome is not a failed call.
    expect(body.outcome.changed).toEqual([
      { ref: "refs/heads/develop", change: "updated" },
      { ref: "refs/heads/release", change: "updated" },
    ]);
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("main");
    expect(enrouteDefaultBranch()).toBe("refs/heads/main");

    // The last-run state names HEAD's missing branch and the ones that do exist, so a person
    // reading the mirror card learns why a clone checks nothing out and what to do instead.
    const error = (await mirror())?.lastRun?.error ?? "";
    expect(error).toContain("refs/heads/main");
    expect(error).toContain("develop, release");
    expect(error).toContain("checks nothing out");
    // Read by an operator, so a decision number would be noise rather than a citation.
    expect(error).not.toContain("0058");
    expect(body.last_run.error).toBe(error);
    expect(body.consecutive_failures).toBe(1);
  });

  test("a fetched `main` beside another branch keeps this repository's default", async () => {
    const { request, setFetch, store, enrouteDefaultBranch } = await withMirror();

    setFetch(async () => updated("refs/heads/main", "refs/heads/develop"));

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("main");
    expect(enrouteDefaultBranch()).toBe("refs/heads/main");
    expect((await json(response)).last_run.error).toBeNull();
  });
});
