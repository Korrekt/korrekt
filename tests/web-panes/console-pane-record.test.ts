import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("a console pane fails on its own", () => {
  test("a failed references read leaves the record and its conversation readable", async () => {
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues/1/links",
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain("It broke.");
    expect(page).toContain("The references could not be read");
  });

  test("a reply from the pane comes back to the pane", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        body: "A reply",
        next: "/acme/widgets/issues?selected=1&limit=20",
      }).toString(),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/issues?selected=1&limit=20");
  });

  test("the pane edits the complete label and assignee sets, and comes back to itself", async () => {
    const { web, signedIn } = fixture({
      labels: [
        { name: "bug", color: "d73a4a" },
        { name: "ui", color: "0d74ce" },
      ],
      assignees: [{ login: "octocat" }],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // Both pickers are facts rows: the summary sits beside the value it edits, and the
    // boxes submit the whole set, exactly as the record's own facts rail did.
    expect(page).toContain('class="facts-picker"');
    expect(page).toContain('action="/acme/widgets/issues/1/labels"');
    expect(page).toContain('action="/acme/widgets/issues/1/assignees"');
    expect(page).toContain('name="labels" value="bug"');
    expect(page).toContain('name="assignees" value="octocat"');
    expect(page).toContain('name="return_to" value="/acme/widgets/issues?selected=1"');
    // The state form is still the pane's own, and returns there too.
    expect(page).toContain('action="/acme/widgets/issues/1/state"');

    const labels = await web.request("/acme/widgets/issues/1/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        labels: "bug",
        next: "/acme/widgets/issues?selected=1&state=closed",
      }).toString(),
    });
    expect(labels.status).toBe(303);
    expect(labels.headers.get("location")).toBe("/acme/widgets/issues?selected=1&state=closed");

    const assignees = await web.request("/acme/widgets/issues/1/assignees", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        assignees: "octocat",
        next: "/acme/widgets/issues?selected=1",
      }).toString(),
    });
    expect(assignees.status).toBe(303);
    expect(assignees.headers.get("location")).toBe("/acme/widgets/issues?selected=1");
  });

  test("a form field cannot send the browser to another host", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const forHost = async (next: string) => {
      const response = await web.request("/acme/widgets/issues/1/comments", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ body: "A reply", next }).toString(),
      });
      return response.headers.get("location");
    };

    // A form field is not a redirect policy: an absolute URL or a scheme-relative path in
    // `next` would be an open redirect, so both fall back to the record in the console —
    // the one rendering of it, not the route that redirects there.
    expect(await forHost("https://evil.example/x")).toBe("/acme/widgets/issues?selected=1");
    expect(await forHost("//evil.example/y")).toBe("/acme/widgets/issues?selected=1");
  });

  test("a binary file is refused, not offered as an editor", async () => {
    const { web, signedIn } = fixture({ binary: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/edit/main/logo.png", {
      headers: { cookie },
    });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("not text");
  });

  test("the selected row is the record, so the page does not read it twice", async () => {
    // The detail endpoint fails, and the page is unaffected: the row the list returned is
    // the same document, body included. A second read would only cost the store more.
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues/1",
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=1", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("It broke.");
    expect(page).not.toContain("The record could not be read.");
  });

  test("a record the list does not carry is read alone, and its failure stays in the pane", async () => {
    // The list answered, so its row is the record; asking for a number it did not return
    // is the case that needs its own read — and that is the read that fails here.
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues/2",
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=2", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain("The record could not be read.");
    // The list was read, so it is still a list — a row, not a state box.
    expect(page).toContain('class="crow"');
    expect(page).not.toContain("The records could not be read.");
    expect(page).not.toContain("The filters could not be counted.");
    // The status bar still counts, because the list was read.
    expect(page).toContain("Showing 1 of 1 open issues");
  });
});

describe("the record pane's order", () => {
  test("the record's own words lead, and its reactions and facts follow", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    const at = (needle: string) => page.indexOf(needle);
    expect(at('class="con__head"')).toBeGreaterThan(-1);
    // The commands sit with the title; the body leads, then its reactions and the facts.
    expect(at('class="con__acts"')).toBeGreaterThan(at('class="con__head"'));
    expect(at('class="con__acts"')).toBeLessThan(at("It broke."));
    expect(at("It broke.")).toBeLessThan(at('class="con__reactions"'));
    expect(at('class="con__reactions"')).toBeLessThan(at('class="con__facts"'));
    expect(at('class="con__facts"')).toBeLessThan(at('class="con__reply"'));
    // Edit is a button too: a quiet link on a dark pane reads as a caption.
    expect(page).not.toContain('btn--quiet" href="/acme/widgets/issues/1/edit"');
  });

  test("every reaction is a chip with its count", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The whole vocabulary is on screen as controls, not hidden behind one emoji.
    expect(page.match(/class="pill reaction"/g)?.length).toBe(8);
    for (const label of ["Thumbs up", "Thumbs down", "Confused", "Eyes"]) {
      expect(page).toContain(label);
    }
    expect(page).toContain('action="/acme/widgets/issues/1/react"');
  });

  test("the blocked-by form waits behind one control", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // A reader is not filling this in, so the field is a summary until it is opened.
    expect(page).toContain('aria-label="Add a blocking issue"');
    expect(page).toContain('class="facts-panel"');
    expect(page).toContain('aria-label="Issue this one waits for"');
    // The field takes a number at home or a full reference away (0110), and says so.
    expect(page).toContain("12, or owner/name#12 in another repository");
  });

  test("replies are below the facts, not beside the record's own words", async () => {
    const { web, signedIn } = fixture({
      comments: [
        {
          id: 9,
          body: "A reply in the thread.",
          created_at: "2023-11-14T22:13:20.000Z",
          user: { login: "anner" },
        },
      ],
    });
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    const at = (needle: string) => page.indexOf(needle);
    expect(at("It broke.")).toBeGreaterThan(-1);
    expect(at("It broke.")).toBeLessThan(at('class="con__facts"'));
    expect(at('class="con__facts"')).toBeLessThan(at("A reply in the thread."));
  });

  test("a comment's file is drawn under its words, and a writer may remove it (0099)", async () => {
    const { web, signedIn } = fixture({
      comments: [
        {
          id: 9,
          body: "The trace is attached.",
          created_at: "2023-11-14T22:13:20.000Z",
          user: { login: "anner" },
          attachments: [{ id: 77, name: "trace.log", size: 2048 }],
        },
      ],
    });
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    const at = (needle: string) => page.indexOf(needle);
    expect(at("The trace is attached.")).toBeGreaterThan(-1);
    expect(at("The trace is attached.")).toBeLessThan(at("trace.log"));
    expect(page).toContain("/acme/widgets/issues/comments/9/attachments/77");
    expect(page).toContain("/acme/widgets/issues/comments/9/attachments/77/delete");
    // The reply that carries it: multipart, and an input for the file.
    expect(page).toContain('enctype="multipart/form-data"');
    expect(page).toContain('name="file"');
  });

  test("the reply's files are uploaded to the comment it just posted (0099)", async () => {
    const posts: string[] = [];
    const files: string[] = [];
    const { web, signedIn } = fixture({ commentPosts: posts, commentFiles: files });
    const cookie = await signedIn();

    const form = new FormData();
    form.set("body", "With the trace attached");
    form.set("next", "/acme/widgets/issues?selected=1");
    form.append("file", new File(["bytes"], "trace.log", { type: "text/plain" }));
    const posted = await web.request("/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { cookie },
      body: form,
    });

    expect(posted.status).toBe(303);
    expect(posts).toEqual(["With the trace attached"]);
    expect(files).toEqual(["trace.log"]);
  });

  test("a refused comment shows the reason instead of pretending it was posted (0099)", async () => {
    const { web, signedIn } = fixture({ commentPostFailure: 422 });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ body: "", next: "/acme/widgets/issues" }).toString(),
    });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("body is required.");
  });
});
