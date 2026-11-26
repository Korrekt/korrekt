import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, sessionCookie } from "./fixtures";

installCleanup();

describe("labels and issue editing in the browser", () => {
  test("creates, edits and deletes a label, and edits an issue", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const created = await app.request("/acme/widgets/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        name: "needs-triage",
        color: "d73a4a",
        description: "Look at this soon",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);

    const page = await app.request("/acme/widgets/labels", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("needs-triage");
    expect(markup).toContain("Look at this soon");
    expect(markup).toContain("/acme/widgets/labels/update");

    const renamed = await app.request("/acme/widgets/labels/update", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        original: "needs-triage",
        name: "triage",
        color: "0d74ce",
        description: "Renamed",
      }).toString(),
      redirect: "manual",
    });
    expect(renamed.status).toBe(303);
    const afterRename = await (
      await app.request("/acme/widgets/labels", { headers: { cookie } })
    ).text();
    expect(afterRename).toContain(">triage<");
    expect(afterRename).not.toContain('name="original" value="needs-triage"');

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "First title", body: "Original body" }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);

    const editForm = await app.request("/acme/widgets/issues/1/edit", {
      headers: { cookie },
    });
    expect(editForm.status).toBe(200);
    expect(await editForm.text()).toContain('value="First title"');

    const edited = await app.request("/acme/widgets/issues/1/edit", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        title: "Renamed title",
        body: "New body",
        labels: "triage",
        assignees: "hubot",
        milestone: "",
        state: "closed",
      }).toString(),
      redirect: "manual",
    });
    expect(edited.status).toBe(303);

    // The issue is one record with one rendering: the console's selection.
    const issueMarkup = await (
      await app.request("/acme/widgets/issues?selected=1&state=closed", { headers: { cookie } })
    ).text();
    expect(issueMarkup).toContain("Renamed title");
    expect(issueMarkup).toContain("New body");
    expect(issueMarkup).toContain("hubot");
    expect(issueMarkup).toContain("Closed");

    const removed = await app.request("/acme/widgets/labels/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "triage", confirm: "1" }).toString(),
      redirect: "manual",
    });
    expect(removed.status).toBe(303);
    expect(
      await (await app.request("/acme/widgets/labels", { headers: { cookie } })).text(),
    ).toContain("No labels yet");
  });

  test("a signed-out visitor cannot see the label controls", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/labels");
    const markup = await page.text();
    expect(page.status).toBe(200);
    expect(markup).toContain("No labels yet");
    expect(markup).not.toContain('action="/acme/widgets/labels"');
  });

  test("a scoped label is one chip in two parts and the rail groups its values", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    // `Risk::` is deliberately included: an empty half is a name with a double colon in it,
    // not a scope with nothing under it, so it must not grow an empty chip segment.
    for (const [name, color] of [
      ["Risk::High", "d73a4a"],
      ["Risk::Medium", "bf8700"],
      ["Risk::", "0075ca"],
    ]) {
      const created = await app.request("/acme/widgets/labels", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: name!, color: color!, description: "" }).toString(),
        redirect: "manual",
      });
      expect(created.status).toBe(303);
    }

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        title: "Scoped labels",
        body: "Two values of one scope",
      }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);

    const labelsBody = new URLSearchParams();
    labelsBody.append("labels", "Risk::High");
    labelsBody.append("labels", "Risk::Medium");
    const applied = await app.request("/acme/widgets/issues/1/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: labelsBody.toString(),
      redirect: "manual",
    });
    expect(applied.status).toBe(303);

    const markup = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The chip is still one element whose text is the whole name: scope on the deeper
    // shade, value on the hue, and the separator where a screen reader can hear it.
    expect(markup).toMatch(
      /class="lbl lbl--scoped"[^>]*><span class="lbl__scope">Risk<\/span><span class="visually-hidden">::<\/span><span class="lbl__value">High<\/span><\/span>/,
    );

    // The rail groups the values under the scope and still filters on the full name.
    expect(markup).toContain('<p class="rail-scope">Risk</p>');
    expect(markup).toContain("rail-link rail-link--scoped");
    expect(markup).toContain("labels=Risk%3A%3AHigh");
    expect(markup).toContain("labels=Risk%3A%3AMedium");

    // A name with an empty half stays flat, on the labels page and in the chip.
    const labelsPage = await (
      await app.request("/acme/widgets/labels", { headers: { cookie } })
    ).text();
    expect(labelsPage).toMatch(/class="lbl" style="[^"]*">Risk::<\/span>/);
  });

  test("labels read alphabetically in the labels page, the rail and the picker", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    // Created in an order that is not alphabetical, in two scopes whose names are: only a
    // sort by name can put them back.
    for (const [name, color] of [
      ["zulu", "d73a4a"],
      ["Risk::Low", "bf8700"],
      ["alpha", "0075ca"],
      ["Risk::High", "1a7f37"],
    ]) {
      const created = await app.request("/acme/widgets/labels", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: name!, color: color!, description: "" }).toString(),
        redirect: "manual",
      });
      expect(created.status).toBe(303);
    }

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "Sorted labels", body: "" }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);
    const labelsBody = new URLSearchParams();
    for (const name of ["zulu", "Risk::Low", "alpha", "Risk::High"])
      labelsBody.append("labels", name);
    expect(
      (
        await app.request("/acme/widgets/issues/1/labels", {
          method: "POST",
          headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
          body: labelsBody.toString(),
          redirect: "manual",
        })
      ).status,
    ).toBe(303);

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    const before = (haystack: string, first: string, second: string) => {
      const at = haystack.indexOf(first);
      const then = haystack.indexOf(second);
      expect(at).toBeGreaterThan(-1);
      expect(then).toBeGreaterThan(-1);
      expect(at).toBeLessThan(then);
    };

    // The rail: plain labels first by name, then the scope and its values by name.
    before(page, "labels=alpha", "labels=zulu");
    before(page, "labels=Risk%3A%3AHigh", "labels=Risk%3A%3ALow");

    // The picker in the record's facts lists the repository's labels in the same order.
    before(page, 'value="alpha"', 'value="zulu"');

    // The page that creates and edits them does too.
    const labelsPage = await (
      await app.request("/acme/widgets/labels", { headers: { cookie } })
    ).text();
    before(labelsPage, ">alpha<", ">zulu<");
  });

  test("a selected record is a reading state with a way back to the list", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const created = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "Read me", body: "" }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    await app.request("/acme/widgets/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "bug", color: "d73a4a", description: "" }).toString(),
      redirect: "manual",
    });
    await app.request("/acme/widgets/issues/1/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ labels: "bug" }).toString(),
      redirect: "manual",
    });

    // Below 900px the pane and the list take turns, so the pane has to say how to go back.
    const withSelection = await (
      await app.request("/acme/widgets/issues?labels=bug&selected=1", { headers: { cookie } })
    ).text();
    expect(withSelection).toMatch(
      /class="console console--thread console--views console--reading"/,
    );
    expect(withSelection).toContain('<a class="con__back" href="/acme/widgets/issues?labels=bug">');
    expect(withSelection).toContain("Back to issues");

    // With nothing selected the list is the page, and there is nothing to go back from.
    const without = await (
      await app.request("/acme/widgets/issues", { headers: { cookie } })
    ).text();
    expect(without).toMatch(/class="console console--thread console--views"/);
    expect(without).not.toContain('class="con__back"');
  });
});
