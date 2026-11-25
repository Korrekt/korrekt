import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

describe("a request for changes in the pull pane (0076)", () => {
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

  test("the banner names the reviewer and the dismissal is offered to a writer", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullReviews: [
        {
          id: 9,
          state: "CHANGES_REQUESTED",
          body: "The digest is dropped in this branch.",
          submitted_at: WHEN,
          user: { login: "bjorn" },
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/pulls?selected=2", { headers: { cookie } })
    ).text();

    expect(page).toContain('class="con__hold"');
    expect(page).toContain("@bjorn");
    expect(page).toContain("Merging waits for a new approval");
    expect(page).toContain('action="/acme/widgets/pull/2/reviews/9/dismiss"');
    expect(page).toContain('name="message"');
    // The gate's own sentence is in the facts rail, beside the banner.
    expect(page).toContain("Changes requested by @bjorn");
  });

  test("a dismissed review is drawn as dismissed and does not hold", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullReviews: [
        {
          id: 9,
          state: "DISMISSED",
          body: "The digest is dropped in this branch.",
          submitted_at: WHEN,
          user: { login: "bjorn" },
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/pulls?selected=2", { headers: { cookie } })
    ).text();

    expect(page).not.toContain('class="con__hold"');
    expect(page).toContain("dismissed");
  });
});
