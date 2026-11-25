import { afterEach, describe, expect, test } from "bun:test";
import { NOW, cleanup, create, web } from "./fixtures";

afterEach(cleanup);

describe("the Access tokens page", () => {
  test("create, list, then revoke", async () => {
    const { app, cookie, store } = await web();
    const page = await app.request("/settings/tokens", { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Active tokens");

    const created = await app.request("/settings/tokens", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "laptop", days: "30" }).toString(),
    });
    expect(created.status).toBe(200);
    const html = await created.text();
    expect(html).toContain("Your new token");
    const token = /k1_[A-Za-z0-9_-]+/.exec(html)?.[0];
    expect(token).toBeTruthy();
    expect(html).toContain("laptop");

    const listed = await app.request("/settings/tokens", { headers: { cookie } });
    const listHtml = await listed.text();
    expect(listHtml).toContain("laptop");
    expect(listHtml).not.toContain(token ?? "no-token");

    const id = (await store.tokens.listFor("user-1"))[0]?.id ?? "";

    // The row action is a quiet link; the confirmation is the framework's page, and the
    // button that does it is the solid one.
    const confirm = await app.request(`/settings/tokens/${id}/revoke`, { headers: { cookie } });
    expect(confirm.status).toBe(200);
    const confirmHtml = await confirm.text();
    expect(confirmHtml).toContain("Revoke token &quot;laptop&quot;");
    expect(confirmHtml).toContain('class="btn btn--danger"');
    expect(confirmHtml).toContain('name="confirm" value="1"');

    // A token id that is not the caller's answers like one that does not exist.
    const foreign = await app.request("/settings/tokens/someone-elses/revoke", {
      headers: { cookie },
    });
    expect(foreign.status).toBe(404);

    const revoked = await app.request("/settings/tokens/revoke", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id, confirm: "1" }).toString(),
      redirect: "manual",
    });
    expect(revoked.status).toBe(303);
    expect(revoked.headers.get("location")).toContain("status=revoked");
    expect((await store.tokens.get(id))?.revokedAt).toBe(NOW);

    const again = await app.request("/settings/tokens/revoke", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id, confirm: "1" }).toString(),
      redirect: "manual",
    });
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toContain("status=already");
  });
});
