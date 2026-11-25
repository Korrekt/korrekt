import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fixture } from "./fixtures";

afterEach(cleanup);

describe("an organisation board's pages (0088)", () => {
  const GROUP = { login: "acme", name: "Acme" };

  test("the list draws the board and, for an admin, the form that makes one", async () => {
    const { web, signedIn } = fixture({ board: true });
    const page = await (
      await web.request("/groups/acme/projects", { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("Release 2.0");
    expect(page).toContain('action="/groups/acme/projects"');
  });

  test("a card names its repository and both halves of the move form post", async () => {
    const { web, writes, signedIn } = fixture({ board: true });
    const cookie = await signedIn();
    const page = await (
      await web.request("/groups/acme/projects/7", { headers: { cookie } })
    ).text();
    // The board page needs the organisation to exist; it renders the API's answer either way.
    expect(page).toContain("#41");
    expect(page).toContain('name="repository"');

    await web.request("/groups/acme/projects/7/cards", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        column_id: "11",
        repository: "acme/widgets",
        number: "7",
      }).toString(),
    });
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/orgs/acme/projects/columns/11/cards",
        body: { repository: "acme/widgets", number: 7 },
      },
    ]);
  });
});
