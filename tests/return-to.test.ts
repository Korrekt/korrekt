import { describe, expect, test } from "bun:test";

import { returnPath } from "../src/lib/return-to";

/**
 * The one guard every `return_to`/`next` redirect goes through. A value that leaves the
 * site is an open redirect, however it was spelled.
 */
describe("the return path guard", () => {
  test("keeps a path on this site, query and all", () => {
    expect(returnPath("/acme/widgets/issues?selected=3")).toBe("/acme/widgets/issues?selected=3");
    expect(returnPath("  /acme  ")).toBe("/acme");
  });

  test("refuses an absolute or scheme-relative address", () => {
    for (const value of [
      "https://evil.example/",
      "http://evil.example",
      "//evil.example/",
      "https://evil.example/\\@github.localhost",
    ]) {
      expect(returnPath(value)).toBeUndefined();
    }
  });

  test("refuses a backslash, which a browser reads as a slash", () => {
    expect(returnPath("/\\evil.example")).toBeUndefined();
  });

  test("refuses control characters, which would split the header", () => {
    expect(returnPath("/a\r\nSet-Cookie: x=1")).toBeUndefined();
    expect(returnPath("/a\u0000")).toBeUndefined();
  });

  test("refuses what is not a string or does not start with a slash", () => {
    expect(returnPath(undefined)).toBeUndefined();
    expect(returnPath(12)).toBeUndefined();
    expect(returnPath("evil.example")).toBeUndefined();
    expect(returnPath("")).toBeUndefined();
  });
});
