import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("the upload zone and the editor's default message", () => {
  test("the upload page is a drop zone in front of the native input it submits", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/upload/main/src", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The zone is the picker; the input is still the control that carries the files.
    expect(page).toContain('class="upload__zone"');
    expect(page).toContain("data-upload-zone");
    expect(page).toContain('for="upload-files"');
    expect(page).toContain('type="file"');
    expect(page).toContain('name="files"');
    expect(page).toContain("multiple");
    // The limit is stated where the choice is made, and the script reads the same number.
    expect(page).toContain("up to 32 MiB");
    expect(page).toContain('data-upload-limit="33554432"');
    // The list and the count are announcements, not a second form field.
    expect(page).toContain("data-upload-list");
    expect(page).toContain('aria-live="polite"');
    expect(page).toContain("/assets/console.js?v=");
  });

  test("the console script is served as a versioned asset", async () => {
    const { web } = fixture();
    const response = await web.request("/assets/console.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/javascript");
    const script = await response.text();
    // The hooks the markup carries, plus the editor rule that turns a rename into words.
    expect(script).toContain("data-upload-input");
    expect(script).toContain("data-upload-alert");
    expect(script).toContain("data-rename-from");
    expect(script).toContain("data-find-input");
    expect(script).toContain("data-find-count");
    expect(script).not.toContain("fetch(");
  });

  test("the editor names the path it was opened for, and the message is that default", async () => {
    const { web, signedIn } = fixture({ text: "export const one = 1;\n" });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/edit/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('data-rename-from="src/index.ts"');
    expect(page).toContain('value="Update src/index.ts"');
  });

  test("a new file has no old name, so it carries no rename hook", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/new/main/src/other.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("data-rename-from");
  });
});
