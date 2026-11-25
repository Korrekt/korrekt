/** The public shape of one review, shared by the read and submit routes. */
import type { ReviewRecord } from "../../../store/types";
import { apiUrl, htmlUrl, iso, nodeId, numericId, userJson, type ApiDeps } from "../helpers";

/** The public shape of one review, shared by the read and submit routes. */
export async function reviewJson(
  deps: ApiDeps,
  key: string,
  pullNumberValue: number,
  review: ReviewRecord,
) {
  return {
    id: numericId(review.id),
    node_id: nodeId("PullRequestReview", review.id),
    user: await userJson(deps, review.author.login),
    body: review.body,
    state:
      review.dismissedAt !== undefined
        ? "DISMISSED"
        : review.state === "approved"
          ? "APPROVED"
          : review.state === "changes_requested"
            ? "CHANGES_REQUESTED"
            : "COMMENTED",
    html_url: htmlUrl(
      deps,
      `/${key}/pull/${pullNumberValue}#pullrequestreview-${numericId(review.id)}`,
    ),
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${pullNumberValue}`),
    submitted_at: iso(review.submittedAt),
    commit_id: review.commitId,
    author_association: "MEMBER",
  };
}
