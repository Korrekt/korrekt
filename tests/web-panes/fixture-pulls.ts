import { jsonResponse } from "./fixtures";
import type { FixtureOptions } from "./fixtures";

/**
 * The pull request's stubs, in their own file because the fixture's switch grew past the
 * line budget: one record has a list, a review thread, its comments' files, a suggestion's
 * apply and the merge gate, and saying "no pull" must still fall through to the rest.
 *
 * `undefined` means "this is not a pull request's path" — not "not found" — so the caller
 * keeps answering the other resources.
 */
export function pullStub(
  url: URL,
  request: Request,
  options: FixtureOptions,
): Response | undefined {
  if (!options.pull) return undefined;
  const number = (options.pull as { number: number }).number;

  if (url.pathname === `/repos/acme/widgets/pulls/${number}`) return jsonResponse(options.pull);
  if (url.pathname === `/repos/acme/widgets/pulls/${number}/reviews`) {
    return jsonResponse(options.pullReviews ?? []);
  }
  if (url.pathname === `/repos/acme/widgets/pulls/${number}/comments`) {
    return jsonResponse(options.pullComments ?? []);
  }
  if (url.pathname === `/repos/acme/widgets/pulls/${number}/files`) {
    return jsonResponse(options.files ?? []);
  }
  const suggestion = new RegExp(
    `^/repos/acme/widgets/pulls/${number}/suggestions/(\\d+)/apply$`,
  ).exec(url.pathname);
  if (suggestion && request.method === "POST") {
    if (options.suggestionApplyFailure) {
      return jsonResponse(
        { message: "The suggestion names lines 8-9, but the file has 3 lines." },
        options.suggestionApplyFailure,
      );
    }
    options.suggestionApplies?.push(suggestion[1] ?? "");
    const sha = "a".repeat(40);
    return jsonResponse(
      { sha, html_url: `http://github.localhost/acme/widgets/commit/${sha}` },
      201,
    );
  }
  if (url.pathname === `/repos/acme/widgets/pulls/${number}/merge`) {
    return jsonResponse({
      mergeable: false,
      mergeable_state: "blocked",
      message: "Changes requested by @bjorn; merging waits for their approval or a dismissal",
      requirements: [],
      review_decision: "CHANGES_REQUESTED",
    });
  }
  if (url.pathname === `/repos/acme/widgets/pulls/${number}/requirements`) {
    return jsonResponse({
      configured: false,
      satisfied: true,
      message: "Ready to merge",
      floor: 0,
      requirements: [],
      changed_paths: [],
    });
  }
  return undefined;
}
