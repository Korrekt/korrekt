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

  test("IDP_ALLOWED_HOSTS adds a custom dev host on top of the defaults", async () => {
    const before = process.env.IDP_ALLOWED_HOSTS;
    // Entries a person typed with capitals still match: a URL's hostname is always lowercase.
    process.env.IDP_ALLOWED_HOSTS = "Korrekt.Test, .Dev.Lan";
    const idp = await startMockIdp();
    try {
      const authorize = (redirectUri: string) =>
        fetch(
          `${idp.url}/authorize?client_id=${encodeURIComponent(idp.clientId)}` +
            `&response_type=code&scope=openid&prompt=none` +
            `&redirect_uri=${encodeURIComponent(redirectUri)}`,
          { redirect: "manual" },
        );

      expect((await authorize("http://korrekt.test/login/callback")).status).toBe(302);
      expect((await authorize("http://idp.dev.lan/cb")).status).toBe(302);
      // The setting adds hosts; loopback and `.localhost` keep working beside it.
      expect((await authorize("http://github.localhost/login/callback")).status).toBe(302);
      expect((await authorize("http://127.0.0.1:8899/cb")).status).toBe(302);
      expect((await authorize("https://evil.example/cb")).status).toBe(400);
    } finally {
      idp.stop();
      if (before === undefined) delete process.env.IDP_ALLOWED_HOSTS;
      else process.env.IDP_ALLOWED_HOSTS = before;
    }
  });

  test("a query parameter name cannot break out of the identity form", async () => {
    const idp = await startMockIdp();
    try {
      const name = `"><script>alert(1)</script>`;
      const page = await fetch(
        `${idp.url}/authorize?client_id=${encodeURIComponent(idp.clientId)}` +
          `&response_type=code&scope=openid` +
          `&redirect_uri=${encodeURIComponent("http://github.localhost/login/callback")}` +
          `&${encodeURIComponent(name)}=1`,
        { redirect: "manual" },
      );
      expect(page.status).toBe(200);
      const body = await page.text();
      expect(body).not.toContain("<script>");
      expect(body).toContain(`name="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"`);
    } finally {
      idp.stop();
    }
  });
});
