import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("the stars page", () => {
  test("a starred repository is drawn with the row the repository list uses", async () => {
    const { web, signedIn } = fixture({
      starred: [
        {
          full_name: "acme/widgets",
          private: false,
          description: "Widgets, jigs and the fixture library.",
        },
      ],
    });
    const cookie = await signedIn();
    const html = await (await web.request("/stars", { headers: { cookie } })).text();

    // The same list, not a second shape of repository: a star is a bookmark.
    expect(html).toContain('<ul class="list list--repos">');
    expect(html).toContain('href="/acme/widgets"');
    expect(html).toContain(
      '<span class="list__desc" title="Widgets, jigs and the fixture library.">Widgets, jigs and the fixture library.</span>',
    );
  });

  test("the empty list says how to star, rather than looking broken", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const html = await (await web.request("/stars", { headers: { cookie } })).text();

    expect(html).toContain("No starred repositories yet.");
    expect(html).toContain("<b>Star</b>");
    expect(html).not.toContain("list--repos");
  });

  test("a visitor is sent to sign in, like /home", async () => {
    const { web } = fixture();
    const answer = await web.request("/stars", { redirect: "manual" });

    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe("/login");
  });
});
