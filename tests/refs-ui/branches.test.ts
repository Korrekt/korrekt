import { afterEach, describe, expect, test } from "bun:test";
import { MAIN, cleanup, fixture } from "./fixtures";

afterEach(cleanup);

describe("refs in the browser", () => {
  test("creates a branch from a source ref, through the API", async () => {
    const { app, refs, signIn, form } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const created = await form(cookie, { name: "feature/widgets", source: "main" });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/acme/widgets/branches");
    expect(refs.get("refs/heads/feature/widgets")).toBe(MAIN);

    const listed = await app.request("/acme/widgets/branches", { headers: { cookie } });
    expect(listed.status).toBe(200);
    const page = await listed.text();
    expect(page).toContain("feature/widgets");
    // The list says which ref is the default and which is protected, so a reader knows
    // what deleting would mean before they click.
    expect(page).toContain("Default");
    // A quiet row action that names its object, not a bordered "Delete" on every row.
    expect(page).toContain("Delete feature/widgets…");
    expect(page).toContain("btn btn--sm btn--quiet");
    expect(page).not.toMatch(/button[^>]*>\s*Delete\s*</);
  });

  test("refuses a name git itself would refuse, with the reason", async () => {
    const { app, refs, signIn, form } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const response = await form(cookie, { name: "feature..oops", source: "main" });
    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain("may not contain");
    // The reason names the rule; a stack trace or a bare 500 would not.
    expect(page).not.toContain("TypeError");
    expect([...refs.keys()].some((name) => name.includes(".."))).toBe(false);
  });

  test("deletes a branch only after its confirmation page", async () => {
    const { app, refs, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const confirmation = await app.request("/acme/widgets/branches/feature/delete", {
      headers: { cookie },
    });
    expect(confirmation.status).toBe(200);
    const warning = await confirmation.text();
    expect(warning).toContain("Delete branch");
    expect(warning).toContain("feature");
    // A GET is a question, not a mutation: the branch is still there afterwards.
    expect(refs.has("refs/heads/feature")).toBe(true);

    const deleted = await app.request("/acme/widgets/branches/feature/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/acme/widgets/branches");
    expect(refs.has("refs/heads/feature")).toBe(false);
  });

  test("a delete without the confirmation is refused, and the branch survives", async () => {
    const { app, refs, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/widgets/branches/feature/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(response.status).toBe(422);
    expect(refs.has("refs/heads/feature")).toBe(true);
  });

  test("a write the caller may not make is a 403, never a 404", async () => {
    const { app, signIn, form } = fixture();
    // Signed in, but with no `korrekt:acme:write` claim: the API refuses the write.
    const cookie = await signIn([]);

    const response = await form(cookie, { name: "sneaky", source: "main" });
    expect(response.status).toBe(403);
    const page = await response.text();
    expect(page).toContain("does not have permission");
    expect(page).not.toContain("Repository not found");
  });
});
