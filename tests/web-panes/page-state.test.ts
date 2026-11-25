import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

describe("a page draws the state it can name", () => {
  test("a profile carries the open work its counts were already read from", async () => {
    const { web, store, signedIn } = fixture();
    const bucket = store.repo("acme/widgets");
    await bucket.issues.put(
      {
        id: "7",
        version: 1,
        number: 7,
        title: "Document the backup checksums",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    await bucket.pulls.put(
      {
        id: "8",
        version: 1,
        number: 8,
        title: "Warn when a signature fails to verify",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "warn",
        headSha: "e".repeat(40),
        baseRef: "main",
        baseSha: "f".repeat(40),
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    const cookie = await signedIn();

    const page = await (await web.request("/octocat", { headers: { cookie } })).text();

    // README, Profile: the person's work is open pulls and issues, not only the
    // repositories they own.
    expect(page).toContain("Open pull requests");
    expect(page).toContain("Warn when a signature fails to verify");
    expect(page).toContain("Open issues");
    expect(page).toContain("Document the backup checksums");
    expect(page).toContain('href="/acme/widgets/pulls?selected=8"');
    expect(page).toContain('href="/acme/widgets/issues?selected=7"');
    // The store keeps epoch seconds and the card reads a date: without the conversion
    // every row said "updated 1970-01-21".
    expect(page).not.toContain("1970-01-");
    expect(page).toMatch(/updated <time datetime="[^"]+"/);
  });

  test("the repository page states the head commit's checks, and no chip when there are none", async () => {
    const head = {
      sha: "c".repeat(40),
      commit: {
        message: "warn when a signature fails",
        author: { name: "anner", date: new Date(NOW * 1000).toISOString() },
      },
    };
    const passing = fixture({
      head,
      checkRuns: [
        { status: "completed", conclusion: "success" },
        { status: "completed", conclusion: "skipped" },
      ],
    });
    const page = await (await passing.web.request("/acme/widgets")).text();
    expect(page).toContain("Checks passing · 2");

    const failing = fixture({
      head,
      checkRuns: [{ status: "completed", conclusion: "failure" }],
      statuses: ["success"],
    });
    const failed = await (await failing.web.request("/acme/widgets")).text();
    expect(failed).toContain("Checks failing · 1 of 2");

    // Nothing ran: a green mark nobody earned is the one claim a state colour must
    // not make, so the chip is absent rather than "passing".
    const idle = fixture({ head });
    const quiet = await (await idle.web.request("/acme/widgets")).text();
    expect(quiet).not.toContain("Checks passing");
  });

  test("the watch and star toggles show their own counts and their state", async () => {
    const watched = fixture({
      repo: {
        viewer_starred: true,
        viewer_watching: true,
        stargazers_count: 4,
        // `watchers_count` is the star alias on GitHub; the button must read this one.
        subscribers_count: 3,
      },
    });
    const page = await (await watched.web.request("/acme/widgets")).text();
    expect(page).toContain('Watching<span class="pill pill--plain">3</span>');
    expect(page).toContain('Starred<span class="pill pill--plain">4</span>');
    expect(page).toContain('aria-pressed="true"');

    const off = fixture({
      repo: {
        viewer_starred: false,
        viewer_watching: false,
        stargazers_count: 4,
        subscribers_count: 3,
      },
    });
    const idle = await (await off.web.request("/acme/widgets")).text();
    expect(idle).toContain('Watch<span class="pill pill--plain">3</span>');
    expect(idle).toContain('Star<span class="pill pill--plain">4</span>');
    expect(idle).not.toContain('aria-pressed="true"');
  });
});
