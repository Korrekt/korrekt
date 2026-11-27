import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("the home repository list", () => {
  test("a row is one line, with the description beside the name", async () => {
    const { web, signedIn } = fixture({
      userRepos: [
        {
          full_name: "acme/widgets",
          private: false,
          description: "Widgets, jigs and the fixture library.",
        },
        { full_name: "octocat/enroute-041", private: false },
      ],
    });
    const cookie = await signedIn();
    const html = await (await web.request("/repositories", { headers: { cookie } })).text();

    // A description on its own line made the row as tall as its text: one card held
    // 50px, 75px and 99px rows, and nothing shared a baseline. Inline, the row is dense,
    // and a repository without a description is the same height as one with.
    expect(html).toContain('<ul class="list list--repos">');
    expect(html).toContain(
      '<span class="list__desc" title="Widgets, jigs and the fixture library.">Widgets, jigs and the fixture library.</span>',
    );
    expect(html).not.toContain('class="list__meta"');
  });
});
