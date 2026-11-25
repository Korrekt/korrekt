import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("a blob is shown for what it is", () => {
  test("a binary blob is named binary, offered as a download, and never decoded", async () => {
    const { web, signedIn } = fixture({ binary: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/logo.png", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The pane says what it is, how big it is, and where to get it — not "here is code".
    expect(page).toContain("Binary file");
    expect(page).toContain("4 bytes");
    expect(page).toContain('href="/acme/widgets/raw/main/logo.png"');
    expect(page).toContain('download=""');
    expect(page).not.toContain("code__line");
    expect(page).not.toContain("\uFFFD");
    // There are no lines to find, so the pane offers no find field.
    expect(page).not.toContain("data-find-in-file");

    // The frame, the rail and the file's facts survive; blame does not, because a blob
    // with no lines has no last commit per line.
    expect(page).toContain('class="console-rail"');
    expect(page).toContain('class="console-side"');
    expect(page).toContain(">File</h2>");
    expect(page).not.toContain("Last touched");
    expect(page).not.toContain("/acme/widgets/blame/main/logo.png");
  });

  test("an image blob is previewed from the raw URL, not decoded", async () => {
    const { web, signedIn } = fixture({ image: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/logo.png", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain('<img src="/acme/widgets/raw/main/logo.png"');
    expect(page).toContain("image/png");
    expect(page).toContain("download");
    expect(page).not.toContain("\uFFFD");
    expect(page).not.toContain("code__line");
  });

  test("a text blob is still rendered as code", async () => {
    const { web, signedIn } = fixture({ text: "export const one = 1;\n" });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain('class="console-list code"');
    expect(page).toContain('class="code__line"');
    // The text rendering keeps its own facts line, unchanged by the binary work.
    expect(page).toContain("<strong>2</strong> lines · 22 bytes");
    expect(page).not.toContain("Binary file");
  });
});
