/** The issues, their conversation and the states the console screenshots show. */

export interface SeedComment {
  author: string;
  body: string;
}

export interface SeedReaction {
  author: string;
  content: "+1" | "-1" | "laugh" | "hooray" | "confused" | "heart" | "rocket" | "eyes";
}

export interface SeedIssue {
  title: string;
  body: string;
  labels: string[];
  assignees?: string[];
  milestone?: number;
  priority?: "low" | "medium" | "high" | "urgent";
  status?: "not_now" | "todo" | "in_progress" | "on_hold" | "in_review";
  closed?: boolean;
  comments?: SeedComment[];
  reactions?: SeedReaction[];
}

export const SELECTED_TITLE = "Add a health check for the object store";
