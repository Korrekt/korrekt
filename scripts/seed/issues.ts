import { ISSUES_A } from "./issues-a";
import { ISSUES_B } from "./issues-b";

export { SELECTED_TITLE } from "./issues-types";
export type { SeedComment, SeedIssue, SeedReaction } from "./issues-types";

export const ISSUES = [...ISSUES_A, ...ISSUES_B];
