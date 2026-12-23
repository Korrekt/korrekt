import { describe, expect, test } from "bun:test";

import { CONTENT_SECURITY_POLICY } from "../src/web/csp";
import { fixture } from "./web-panes/fixture";

/** The bodies a browser hashes for CSP: every <script> with no src attribute. */
function inlineScripts(html: string): string[] {
  const bodies: string[] = [];
  for (const match of html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    bodies.push(match[1] ?? "");
  }
  return bodies;
}

function hashOf(script: string): string {
  return `'sha256-${new Bun.CryptoHasher("sha256").update(script).digest("base64")}'`;
}

describe("the content security policy", () => {
  test("every inline script a page writes is allowed by the hash of its text", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const pages: Array<[string, boolean]> = [
      ["/login", false],
      ["/home", true],
      ["/settings/security", true],
      ["/acme/widgets", true],
      ["/acme/widgets/issues?selected=1", true],
      ["/acme/widgets/issues/new", true],
      ["/board", true],
    ];
    const count = { inline: 0 };
    for (const [path, withCookie] of pages) {
      const response = await web.request(path, withCookie ? { headers: { cookie } } : {});
      expect(response.status).toBe(200);
      const policy = response.headers.get("content-security-policy");
      expect(policy).toBe(CONTENT_SECURITY_POLICY);
      for (const script of inlineScripts(await response.text())) {
        expect(policy).toContain(hashOf(script));
        count.inline += 1;
      }
    }
    // A check over pages that happened to have no inline script would pass for nothing.
    expect(count.inline).toBeGreaterThan(4);
  });

  test("an asset is not a document and carries no policy", async () => {
    const { web } = fixture();
    const response = await web.request("/avatars/acme/widgets");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBeNull();
  });

  test("script is named by hash, never by a blanket unsafe-inline", () => {
    expect(CONTENT_SECURITY_POLICY).toContain("script-src 'self' 'sha256-");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(CONTENT_SECURITY_POLICY).toContain("object-src 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("base-uri 'none'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
  });
});
