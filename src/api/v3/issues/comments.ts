import { reactionsFor, summariseReactions } from "../../../store/reactions";
import type { CommentRecord, RepoStore } from "../../../store/types";
import { apiUrl, htmlUrl, iso, nodeId, numericId, userJson, type ApiDeps } from "../helpers";
import { listJson } from "./comment-attachments";

export async function commentJson(
  deps: ApiDeps,
  key: string,
  comment: CommentRecord,
  repo: RepoStore,
): Promise<Record<string, unknown>> {
  const url = apiUrl(deps, `/repos/${key}/issues/comments/${numericId(comment.id)}`);

  return {
    url,
    html_url: htmlUrl(
      deps,
      `/${key}/issues/${comment.subjectNumber}#issuecomment-${numericId(comment.id)}`,
    ),
    issue_url: apiUrl(deps, `/repos/${key}/issues/${comment.subjectNumber}`),
    id: numericId(comment.id),
    node_id: nodeId("IssueComment", comment.id),
    user: await userJson(deps, comment.author.login),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.updatedAt),
    author_association: "MEMBER",
    body: comment.body,
    // The comment's files, so the console reads them with the comment and not once more
    // per file (0099).
    attachments: await listJson(deps, key, comment),
    reactions: summariseReactions(
      await reactionsFor(repo, "comment", comment.subjectNumber, comment.id),
    ),
    performed_via_github_app: null,
  };
}

export async function findComment(repo: RepoStore, id: number): Promise<CommentRecord | undefined> {
  return (await repo.comments.list()).find(
    (comment) => comment.subjectType === "issue" && numericId(comment.id) === id,
  );
}
