import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fixture } from "./fixtures";

afterEach(cleanup);

describe("blocking in the web tier (0087)", () => {
  test("the settings page lists who is blocked and can unblock", async () => {
    const { web, writes, signedIn } = fixture({
      blocked: ["dana"],
    });
    const cookie = await signedIn();
    const page = await (await web.request("/settings/blocks", { headers: { cookie } })).text();
    expect(page).toContain("@dana");
    expect(page).toContain('action="/settings/blocks/dana/remove"');
    expect(page).toContain('action="/settings/blocks"');

    const unblocked = await web.request("/settings/blocks/dana/remove", {
      method: "POST",
      headers: { cookie },
    });
    expect(unblocked.status).toBe(303);
    expect(writes).toEqual([{ method: "DELETE", path: "/user/blocks/dana", body: undefined }]);
  });

  test("a blocked profile offers Unblock instead of Follow", async () => {
    const { web, signedIn } = fixture({ blocked: ["dana"] });
    const cookie = await signedIn();
    const page = await (await web.request("/users/dana", { headers: { cookie } })).text();
    expect(page).toContain("Unblock");
    expect(page).not.toContain('action="/users/dana/follow"');
  });
});
