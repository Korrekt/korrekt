import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

describe("a console pane fails on its own", () => {
  test("a failed records read leaves the rail, the list's state and the record pane", async () => {
    const { web, signedIn } = fixture({
      // The list endpoint answers 500; the record endpoint answers correctly.
      fail: (path) => path === "/repos/acme/widgets/issues",
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=1", {
      headers: { cookie },
    });
    // The 5xx is caught at the routed read: it does not become the page's status, and it
    // never reaches `web.onError`.
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).not.toMatch(/<h1[^>]*>\s*(?:<span>)?500(?:<\/span>)?\s*<\/h1>/);

    // The frame survives, and the pane that could be read still says what it knows.
    expect(page).toContain('class="console-rail"');
    expect(page).toContain('class="console-side"');
    expect(page).toContain('class="console-foot"');
    expect(page).toContain("It broke.");

    // The list and the rail name the failure in their own panes, not as "nothing here".
    expect(page).toContain("The records could not be read.");
    expect(page).toContain("The filters could not be counted.");
    expect(page).not.toContain("No issues match this view.");

    // The API's own sentence is carried, not replaced by a guess at one.
    expect(page).toContain("the projection could not be read");

    // A retry re-requests the address that failed, filters and selection included.
    expect(page).toContain('href="/acme/widgets/issues?selected=1"');

    // The status bar reports the unknown as unknown rather than as zero.
    expect(page).toContain("the counts could not be read");
  });

  test("the record pane carries the conversation, not a link to it", async () => {
    const { web, signedIn } = fixture({
      comments: [
        {
          id: 7,
          body: "Reproduced on 0.4.1.",
          created_at: new Date(NOW * 1000).toISOString(),
          user: { login: "bjorn" },
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The record and its replies are one thread, in the pane: opening the record's own
    // page must not be the only way to read what was said about it.
    expect(page).toContain('class="con__thread"');
    expect(page).toContain("It broke.");
    expect(page).toContain("Reproduced on 0.4.1.");
    expect(page).toContain('class="con__comment"');

    // And the reply is a form in the same pane, naming the address it returns to.
    expect(page).toContain('class="con__reply"');
    expect(page).toContain('action="/acme/widgets/issues/1/comments"');
    expect(page).toContain('name="return_to" value="/acme/widgets/issues?selected=1"');
    // Markdown is written here, so the editor the record's own page uses is the one here.
    expect(page).toContain("data-markdown-editor");
  });

  test("the Linked fact draws the references the API resolved, here and elsewhere", async () => {
    const { web, signedIn } = fixture({
      linked: [
        {
          repository: "acme/widgets",
          number: 2,
          kind: "pull",
          title: "Warn when a hook signature fails to verify",
          state: "open",
        },
        {
          repository: "other/repo",
          number: 9,
          kind: "issue",
          title: "Stale signature window on the mirror",
          state: "closed",
        },
        {
          repository: "other/repo",
          number: 10,
          kind: null,
          title: null,
          state: null,
        },
        {
          repository: "acme/widgets",
          number: 99,
          kind: null,
          title: null,
          state: null,
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The mock's row: a number, and the title the viewer may read (0071, 0090).
    expect(page).toContain("<dt>Linked</dt>");
    expect(page).toContain('href="/acme/widgets/pulls?selected=2"');
    expect(page).toContain("Warn when a hook signature fails to verify");
    expect(page).toContain('href="/other/repo/issues?selected=9"');
    expect(page).toContain("other/repo#9");
    expect(page).toContain("Stale signature window on the mirror");
    // The state is a pill, always: the header's open pill and the linked open pull are
    // both there, and the closed target is purple rather than a muted word.
    expect(page.match(/pill--open/g)).toHaveLength(2);
    expect(page).toContain("pill--shut");
    // 0090: a row the API did not resolve draws nothing, local or elsewhere.
    expect(page).not.toContain("other/repo#10");
    expect(page).not.toContain(">#99</a>");
    expect(page).not.toContain("selected=99");
  });

  test("a record whose only reference is elsewhere draws it when resolved", async () => {
    const { web, signedIn } = fixture({
      linked: [
        {
          repository: "other/repo",
          number: 9,
          kind: "issue",
          title: "Stale signature window on the mirror",
          state: "closed",
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain("<dt>Linked</dt>");
    expect(page).toContain('href="/other/repo/issues?selected=9"');
    expect(page).toContain("Stale signature window on the mirror");
    expect(page).toContain("pill--shut");
  });

  test("a linked draft pull wears the Draft pill", async () => {
    const { web, signedIn } = fixture({
      linked: [
        {
          repository: "other/repo",
          number: 12,
          kind: "pull",
          title: "A draft proposal",
          state: "open",
          draft: true,
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain('href="/other/repo/pulls?selected=12"');
    expect(page).toContain("pill--draft");
    expect(page).toContain(">Draft</span>");
  });

  test("an unresolved reference elsewhere draws no Linked row", async () => {
    const { web, signedIn } = fixture({
      linked: [
        {
          repository: "other/repo",
          number: 9,
          kind: null,
          title: null,
          state: null,
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).not.toContain("<dt>Linked</dt>");
    expect(page).not.toContain("other/repo#9");
  });

  test("a console row keeps the title's room at a narrow width", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The bar's copy of the repository is the first thing a phone width drops: the
    // masthead's scope and the heading already name it, and the actions need the room.
    expect(page).toContain('class="muted console-bar__repo"');

    // The footer's slice and repository are one element, so one rule can drop them
    // together and keep the selection and `Load more`.
    expect(page).toContain('class="console-foot__extra"');
    const extra = page.slice(page.indexOf('class="console-foot__extra"'));
    expect(extra).toContain("Showing");
    expect(extra).toContain("acme/widgets");

    // The author and age are the byline; the comment count is not, because it stays
    // when the byline goes.
    const row = page.slice(
      page.indexOf('class="crow"'),
      page.indexOf("</a>", page.indexOf('class="crow"')),
    );
    expect(row).toContain('class="crow-meta"');
    expect(row).toContain('class="crow-byline"');
    expect(row.indexOf('class="crow-byline"')).toBeGreaterThan(row.indexOf('class="crow-meta"'));
    expect(row.slice(row.indexOf('class="crow-byline"'))).toContain("octocat");
  });
});
