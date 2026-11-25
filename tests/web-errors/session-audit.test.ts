import { afterEach, describe, expect, test } from "bun:test";
import { NOW, cleanup, REPOSITORY, lookup, fixture } from "./fixtures";

afterEach(cleanup);

describe("a session is never handed out unrecorded", () => {
  test("a sign-in that cannot be recorded leaves the browser signed out", async () => {
    const { app, identity, store } = fixture(lookup(async () => REPOSITORY));
    await store.users.put({ id: "octocat", version: 1, login: "octocat", updatedAt: NOW }, 0);
    // A real code, minted while the audit log still works; the failure is the write
    // that would record the sign-in itself.
    const minted = await identity.mintSignInCode({
      login: "octocat",
      actor: { sub: "user-1", login: "octocat" },
    });
    store.audit.put = async () => {
      throw new Error("the audit log is unwritable");
    };

    const response = await app.request("/login/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "octocat", code: minted.code }).toString(),
    });

    // Audit is fail-closed (0038). A cookie set before the record would leave someone
    // signed in with nothing in the log saying so, which is the one outcome the rule
    // exists to prevent.
    expect(response.status).not.toBe(303);
    expect(response.headers.getSetCookie?.() ?? []).toEqual([]);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
