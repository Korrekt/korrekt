import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fixture } from "./fixtures";

afterEach(cleanup);

describe("the signing keys page (0086)", () => {
  test("lists both formats and offers a form for each", async () => {
    const { web, signedIn } = fixture({
      gpgKeys: [
        {
          id: 11,
          key_id: "C73CF988C014AADE",
          fingerprint: "C6C4CC393B1AA790DF79DCEBC73CF988C014AADE",
          emails: [{ email: "signer@example.com" }],
          created_at: "2023-11-14T00:00:00Z",
        },
      ],
      sshKeys: [
        {
          id: 12,
          key: "ssh-ed25519 AAAA you@host",
          title: "Laptop",
          created_at: "2023-11-14T00:00:00Z",
        },
      ],
    });
    const page = await (
      await web.request("/settings/keys", { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("C6C4CC393B1AA790DF79DCEBC73CF988C014AADE");
    expect(page).toContain("signer@example.com");
    expect(page).toContain("Laptop");
    expect(page).toContain('action="/settings/keys/gpg"');
    expect(page).toContain('action="/settings/keys/ssh"');
    expect(page).toContain('action="/settings/keys/gpg/11/delete"');
  });

  test("a posted key reaches the API, and a refusal comes back to the page", async () => {
    const { web, writes, signedIn } = fixture();
    const cookie = await signedIn();
    const form = { cookie, "content-type": "application/x-www-form-urlencoded" };

    const added = await web.request("/settings/keys/ssh", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ key: "ssh-ed25519 AAAA you@host", title: "Laptop" }).toString(),
    });
    expect(added.status).toBe(303);
    expect(added.headers.get("location")).toBe("/settings/keys?status=added");
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/user/ssh_signing_keys",
        body: { key: "ssh-ed25519 AAAA you@host", title: "Laptop" },
      },
    ]);

    const refused = fixture({ fail: (path, method) => method === "POST" });
    const refusal = await refused.web.request("/settings/keys/gpg", {
      method: "POST",
      headers: {
        cookie: await refused.signedIn(),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ armored_key: "nope" }).toString(),
    });
    expect(refusal.status).toBe(303);
    expect(refusal.headers.get("location")).toContain("error=That%20key%20is%20not%20a%20key.");
  });
});
