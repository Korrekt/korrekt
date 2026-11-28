import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

// A relation names each end by `(repository, number)` (0110), so the console draws a far
// end in full and keeps the bare number at home. Split from the schedule suite to stay
// under the file budget.
function end(number: number, repository: string, title: string, state = "open") {
  return {
    number,
    repository,
    repository_url: `http://api.github.localhost/repos/${repository}`,
    title,
    state,
    html_url: `http://github.localhost/${repository}/issues/${number}`,
  };
}

/** A subtask row is the same end plus the schedule the list reads (0093). */
function subtask(number: number, repository: string, title: string) {
  return { ...end(number, repository, title), priority: null, due_on: null };
}

describe("the console draws a relation at both ends (0110)", () => {
  test("a blocker in another repository is drawn in full and opens there", async () => {
    const { web, signedIn } = fixture({
      dependencies: {
        blocked_by: [
          end(12, "acme/gears", "Fix the lathe"),
          end(9, "acme/widgets", "Hook verifier rejects the vector"),
        ],
        blocking: [end(13, "acme/gears", "Publish the release")],
      },
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain("acme/gears#12");
    expect(page).toContain('href="/acme/gears/issues?selected=12"');
    // A row at home keeps the bare number and stays in this repository's console.
    expect(page).toContain(">#9<");
    expect(page).toContain('href="/acme/widgets/issues?selected=9"');
    // The qualified form is for the far end only: at home it would read as a foreign link.
    expect(page).not.toContain("acme/widgets#9");
    // Both directions are the same renderer, so "Blocking" is drawn the same way.
    expect(page).toContain("acme/gears#13");
  });

  test("the parent chip and the subtask rows use that same renderer", async () => {
    const { web, signedIn } = fixture({
      issue: { parent: null, parent_ref: "acme/gears#12" },
      subtasks: [subtask(40, "acme/gears", "Fix the lathe"), subtask(41, "acme/widgets", "Tag it")],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain('href="/acme/gears/issues?selected=12"');
    expect(page).toContain("acme/gears#40");
    expect(page).toContain('href="/acme/gears/issues?selected=40"');
    expect(page).toContain('href="/acme/widgets/issues?selected=41"');
    // The picker holds the relation it edits, so the qualified form is what it opens on.
    expect(page).toContain('value="acme/gears#12"');
  });

  test("a parent at home keeps its bare number even when the API also sends a ref", async () => {
    // The API sends `parent_ref` for every parent, local ones included (0110). The console
    // must not pass that through as the reader's view of their own repository.
    const { web, signedIn } = fixture({ issue: { parent: 7, parent_ref: "acme/widgets#7" } });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    const parent = /<dt>Parent<\/dt>[\s\S]*?<\/dd>/.exec(page)?.[0] ?? "";
    expect(parent).toContain(">#7<");
    expect(parent).not.toContain("acme/widgets#7");
    expect(parent).toContain('value="7"');
  });

  test("a parent the reader cannot read is absent, not a placeholder", async () => {
    // The API answers no parent at all when its repository is unreadable (0110), so this
    // page is the one a reader gets: the fact says nothing is there and names no number.
    const { web, signedIn } = fixture({ issue: { parent: null, parent_ref: null } });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    const parent = /<dt>Parent<\/dt>[\s\S]*?<\/dd>/.exec(page)?.[0] ?? "";
    expect(parent).toContain("none");
    expect(parent).not.toContain("<a");
    expect(page).not.toContain("other/secret");
  });
});

describe("the relation forms take the qualified form (0110)", () => {
  const post = (web: ReturnType<typeof fixture>["web"], cookie: string, path: string, body: {}) =>
    web.request(path, {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...body, next: "/acme/widgets/issues?selected=1" }).toString(),
    });

  test("the add field passes either shape to the API, and says so", async () => {
    const dependencyPosts: Array<Record<string, unknown>> = [];
    const { web, signedIn } = fixture({ dependencyPosts });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain("12, or owner/name#12 in another repository");

    await post(web, cookie, "/acme/widgets/issues/1/dependencies", { number: "acme/gears#12" });
    await post(web, cookie, "/acme/widgets/issues/1/dependencies", { number: "12" });
    expect(dependencyPosts).toEqual([{ number: "acme/gears#12" }, { number: "12" }]);
  });

  test("the parent field sends what was typed, or null when it is empty", async () => {
    const issuePatches: Array<Record<string, unknown>> = [];
    const { web, signedIn } = fixture({ issuePatches });
    const cookie = await signedIn();

    await post(web, cookie, "/acme/widgets/issues/1/parent", { number: "acme/gears#12" });
    await post(web, cookie, "/acme/widgets/issues/1/parent", { number: "" });
    expect(issuePatches).toEqual([{ parent: "acme/gears#12" }, { parent: null }]);

    // The edit form's field is the same field, so it carries the same two shapes.
    await post(web, cookie, "/acme/widgets/issues/1/edit", {
      title: "A bug",
      parent: "acme/gears#12",
    });
    await post(web, cookie, "/acme/widgets/issues/1/edit", { title: "A bug", parent: "" });
    expect(issuePatches[2]?.parent).toBe("acme/gears#12");
    expect(issuePatches[3]?.parent).toBeNull();
  });

  test("removing a blocker away from home names its repository in the query", async () => {
    const dependencyRemovals: string[] = [];
    const { web, signedIn } = fixture({ dependencyRemovals });
    const cookie = await signedIn();

    await post(web, cookie, "/acme/widgets/issues/1/dependencies/12/remove?repo=acme/gears", {});
    expect(dependencyRemovals).toEqual([
      "/repos/acme/widgets/issues/1/dependencies/blocked_by/12?repo=acme%2Fgears",
    ]);
  });
});
