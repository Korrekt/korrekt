import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerAttachmentRoutes } from "./attachments";
import { registerCommentAttachmentRoutes } from "./comment-attachments";
import { registerAssigneeRoutes } from "./routes-assignees";
import { registerIssueCommentRoutes } from "./routes-comments";
import { registerIssueDetailRoutes } from "./routes-issue";
import { registerLabelRoutes } from "./routes-labels";
import { registerIssueListRoutes } from "./routes-list";
import { registerIssueLockRoutes } from "./routes-lock";
import { registerMilestoneRoutes } from "./routes-milestones";
import { registerSubtaskRoutes } from "./routes-subtasks";

export { labelColour, labelJson } from "./labels";
export { normaliseLabels, stringList } from "./string-list";
export type { IssueListQuery } from "./query";
export { issueListQuery, selectIssues } from "./query";

/**
 * Issues, labels, assignees and milestones.
 *
 * Registration order is the order the routes were declared in, which is what makes the
 * lock and comment paths win over `/:number`.
 */
export function registerIssueRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerIssueListRoutes(api, deps);
  registerSubtaskRoutes(api, deps);
  registerIssueDetailRoutes(api, deps);
  registerAttachmentRoutes(api, deps);
  // Comment files live under the same comment the record pane reads them from (0099).
  registerCommentAttachmentRoutes(api, deps);
  registerIssueLockRoutes(api, deps);
  registerIssueCommentRoutes(api, deps);
  registerLabelRoutes(api, deps);
  registerAssigneeRoutes(api, deps);
  registerMilestoneRoutes(api, deps);
}
