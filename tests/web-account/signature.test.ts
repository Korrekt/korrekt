import { afterEach, describe, expect, test } from "bun:test";
import { SHA, cleanup, fixture, SIGNED } from "./fixtures";

afterEach(cleanup);

describe("a signature in the web tier (0086)", () => {
  test("a verified commit says so on its page and in the history", async () => {
    const { web, signedIn } = fixture({ verification: SIGNED });
    const cookie = await signedIn();
    const page = await (
      await web.request(`/acme/widgets/commit/${SHA}`, { headers: { cookie } })
    ).text();
    expect(page).toContain("Verified");

    const history = await (
      await web.request("/acme/widgets/commits/main", { headers: { cookie } })
    ).text();
    expect(history).toContain("Verified");
  });

  test("an unsigned commit carries no badge at all", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request(`/acme/widgets/commit/${SHA}`, { headers: { cookie } })
    ).text();
    expect(page).not.toContain("Verified");
    expect(page).not.toContain("Unverified");
  });

  test("a signature that does not verify says so", async () => {
    const { web, signedIn } = fixture({
      verification: { verified: false, reason: "invalid", signature: SIGNED.signature },
    });
    const page = await (
      await web.request(`/acme/widgets/commit/${SHA}`, { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("Unverified");
  });
});
