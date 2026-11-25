import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fixture } from "./fixtures";

afterEach(cleanup);

describe("the board pages (0085)", () => {
  test("the list draws every board and one form that creates", async () => {
    const { web, signedIn } = fixture();
    const page = await (
      await web.request("/acme/widgets/projects", { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("Release 2.0");
    expect(page).toContain('action="/acme/widgets/projects"');
    expect(page).toContain("Create board");
  });

  test("the board draws a column per lane and a form on every card", async () => {
    const { web, signedIn } = fixture({ board: true });
    const response = await web.request("/acme/widgets/projects/7", {
      headers: { cookie: await signedIn() },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("What ships next");
    expect(page).toContain("Todo");
    expect(page).toContain("#41");
    expect(page).toContain("Passkeys");
    expect(page).toContain("No cards");
    // Move and remove are one form: the buttons say which, and both post to the card.
    expect(page).toContain('action="/acme/widgets/projects/7/cards/21"');
    expect(page).toContain('name="remove"');
    expect(page).toContain('action="/acme/widgets/projects/7/cards"');
  });

  test("a create posts the name and lands on the new board", async () => {
    const { web, writes, signedIn } = fixture();
    const response = await web.request("/acme/widgets/projects", {
      method: "POST",
      headers: {
        cookie: await signedIn(),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ name: "Release", body: "Next" }).toString(),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/projects/7");
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/repos/acme/widgets/projects",
        body: { name: "Release", body: "Next" },
      },
    ]);
  });

  test("a card is added by number and moved by column, and removed through the same form", async () => {
    const { web, writes, signedIn } = fixture({ board: true });
    const cookie = await signedIn();
    const form = { cookie, "content-type": "application/x-www-form-urlencoded" };

    await web.request("/acme/widgets/projects/7/cards", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ column_id: "11", number: "41" }).toString(),
    });
    await web.request("/acme/widgets/projects/7/cards/21", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ column_id: "12" }).toString(),
    });
    await web.request("/acme/widgets/projects/7/cards/21", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ column_id: "12", remove: "1" }).toString(),
    });

    expect(writes).toEqual([
      {
        method: "POST",
        path: "/repos/acme/widgets/projects/columns/11/cards",
        body: { number: 41 },
      },
      {
        method: "PATCH",
        path: "/repos/acme/widgets/projects/columns/cards/21",
        body: { column_id: 12 },
      },
      {
        method: "DELETE",
        path: "/repos/acme/widgets/projects/columns/cards/21",
        body: undefined,
      },
    ]);
  });

  test("a refusal is the API's own sentence, not a page that pretends it worked", async () => {
    const { web, signedIn } = fixture({
      board: true,
      fail: (path, method) => method !== "GET" && path.endsWith("/cards"),
    });
    const response = await web.request("/acme/widgets/projects/7/cards", {
      method: "POST",
      headers: {
        cookie: await signedIn(),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ column_id: "11", number: "41" }).toString(),
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("that board is read only");
  });
});
