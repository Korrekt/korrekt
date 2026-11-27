import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

/**
 * The pull pane draws a suggested change inside the thread it belongs to (0103): the
 * words, the proposal as added diff rows, and — for a writer — the form that applies it.
 */

const WHEN = new Date(NOW * 1000).toISOString();
const PULL = {
  number: 2,
  title: "Warn when a signature fails to verify",
  body: "The verifier now refuses the branch that drops the digest.",
  state: "open",
  draft: false,
  merged: false,
  user: { login: "anner" },
  head: { ref: "warn", sha: "e".repeat(40) },
  base: { ref: "main", sha: "f".repeat(40) },
  created_at: WHEN,
  updated_at: WHEN,
};

const SUGGESTION = {
  id: 41,
  body: "Both guards are one:\n\n```suggestion\nif (!a) return false;\n```",
  path: "src/hooks/reasons.ts",
  line: 9,
  created_at: WHEN,
  user: { login: "bjorn" },
  resolved: false,
};

describe("a suggested change in the pull pane (0103)", () => {
  test("the writer reads the words, the proposal, and the control that applies it", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullComments: [SUGGESTION],
    });
    const page = await (
      await web.request("/acme/widgets/pulls?selected=2", {
        headers: { cookie: await signedIn() },
      })
    ).text();

    // The words come first and the fence does not: it is drawn as the proposal, once.
    expect(page).toContain("Both guards are one");
    expect(page).toContain("diffline diffline--add");
    expect(page).toContain("if (!a) return false;");
    expect(page).not.toContain("```suggestion");
    expect(page).toContain('action="/acme/widgets/pull/2/comments/41/apply-suggestion"');
    expect(page).toContain("Apply suggestion");
  });

  test("the apply form posts the comment, and the pane comes back here", async () => {
    const applies: string[] = [];
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullComments: [SUGGESTION],
      suggestionApplies: applies,
    });
    const cookie = await signedIn();
    const applied = await web.request("/acme/widgets/pull/2/comments/41/apply-suggestion", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "next=%2Facme%2Fwidgets%2Fpulls%3Fselected%3D2",
    });
    expect(applied.status).toBe(303);
    expect(applies).toEqual(["41"]);
    // Back to the console the writer was reading, not to the record's own page.
    expect(applied.headers.get("location")).toBe("/acme/widgets/pulls?selected=2");
  });

  test("a refused apply says which rule refused it", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullComments: [SUGGESTION],
      suggestionApplyFailure: 422,
    });
    const refused = await web.request("/acme/widgets/pull/2/comments/41/apply-suggestion", {
      method: "POST",
      headers: { cookie: await signedIn(), "content-type": "application/x-www-form-urlencoded" },
      body: "next=%2Facme%2Fwidgets%2Fpulls%3Fselected%3D2",
    });
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain("lines 8-9");
  });

  test("a comment with no suggestion draws no proposal", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullComments: [{ ...SUGGESTION, body: "Both guards are one." }],
    });
    const page = await (
      await web.request("/acme/widgets/pulls?selected=2", {
        headers: { cookie: await signedIn() },
      })
    ).text();

    expect(page).toContain("Both guards are one");
    expect(page).not.toContain("Apply suggestion");
  });
});
