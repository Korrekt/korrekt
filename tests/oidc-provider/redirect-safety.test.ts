import { describe, expect, test } from "bun:test";
import { startMockIdp } from "../../dev/idp";

describe("OIDC provider redirect safety", () => {
  test("refuses off-site redirects and keeps loopback working", async () => {
    const idp = await startMockIdp();
    try {
      const authorize = (redirectUri: string) =>
        fetch(
          `${idp.url}/authorize?client_id=${encodeURIComponent(idp.clientId)}` +
            `&response_type=code&scope=openid&prompt=none` +
            `&redirect_uri=${encodeURIComponent(redirectUri)}`,
          { redirect: "manual" },
        );

      const offSite = await authorize("https://evil.example/cb");
      expect(offSite.status).toBe(400);
      expect(offSite.headers.get("location")).toBeNull();

      const logout = await fetch(
        `${idp.url}/logout?post_logout_redirect_uri=${encodeURIComponent("https://evil.example/")}`,
        { redirect: "manual" },
      );
      expect(logout.status).toBe(400);
      expect(logout.headers.get("location")).toBeNull();
      expect(logout.headers.get("set-cookie")).toBeNull();

      for (const target of [
        "http://github.localhost/login/callback",
        "http://127.0.0.1:8899/login/callback",
        "http://idp.localhost:8899/cb",
      ]) {
        const response = await authorize(target);
        expect(response.status).toBe(302);
        expect(response.headers.get("location")?.startsWith(target)).toBe(true);
      }
    } finally {
      idp.stop();
    }
  });
});
