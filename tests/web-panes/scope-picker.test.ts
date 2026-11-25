import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

describe("the scope picker", () => {
  test("the pill beside the logo is a menu, and it lists where you are", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // It drew a chevron while being a plain link — a control promising a menu it did not
    // have. It is a menu now.
    expect(page).toContain('class="menu scope"');
    expect(page).not.toContain('<a class="context"');
    expect(page).toContain("All repositories");
    // The place being rendered is the one marked, and marked twice: the ink rule down the
    // left edge, and a check that survives a narrow panel.
    expect(page).toMatch(/<a class="menu__item" href="\/acme\/widgets" aria-current="page"/);
    expect(page).toContain("Current scope");
  });

  test("a repository the caller cannot read is not offered", async () => {
    const { web, store, signedIn } = fixture();
    await store.repositories.put(
      {
        id: "secret/widgets",
        key: "secret/widgets",
        description: "",
        private: true,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW + 1000,
        createdBy: { sub: "user-2", login: "someone" },
        version: 1,
      },
      0,
    );
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    // Newer than the page's own repository, so it would be first if access were ignored.
    expect(page).not.toContain("secret/widgets");
    expect(page).toContain("acme/widgets");
  });
});
