/**
 * The console views, split by surface: the shell and its primitives, the two record
 * consoles, and the code pages. The barrel is explicit rather than `export *` so the
 * module's surface is exactly what it was when this was one file, and
 * `import … from "./console"` keeps naming the same things.
 */
export { AttachmentFacts, type AttachmentRow } from "./attachments";
export { Board, type BoardProps } from "./board";
export {
  BOARD_COLUMNS,
  boardCard,
  boardCards,
  boardGroup,
  boardGroups,
  columnOf,
  repositoryGroups,
  type BoardCard,
  type BoardGroup,
  type BoardColumnId,
} from "./board-data";
export { BlameConsolePage, type BlameLine, type BlameRange } from "./blame";
export { BlobConsolePage } from "./blob";
export { type CheckRow } from "./checks";
export { CommitConsolePage } from "./commit";
export { CommitsConsolePage, type CommitSummaryRow } from "./commits";
export { CrossIssueConsolePage, type ConsoleViewLink } from "./cross-issues";
export { type ScopeCount } from "./cross-issue-rail";
export { DependencyFacts, type DependencyRow } from "./dependency";
export { DirectoryConsolePage } from "./directory";
export { EditFileConsolePage } from "./edit-file";
export { boardPane, boardPositions, type BoardPane } from "./issue-board-view";
export { IssueConsolePage } from "./issue";
export { CONSOLE_VIEWS, consoleView, type ConsoleView } from "./views-data";
export { LinkedFact, type LinkedRecord } from "./linked";
export { PullConsolePage, type PullRow } from "./pull";
export { ReactionStrip, type ReactionSummaryJson } from "./reactions";
export { anchorOf, commentThreads, type ReviewCommentJson } from "./review-threads";
export { ConsoleShell, type ConsoleShellProps, type PaletteRecord } from "./shell";
export { SuggestionProposal, type ThreadSuggestion } from "./suggestion";
export { RecordReply, RecordThread, type ThreadComment, type ThreadItem } from "./thread";
export { pathHref, type TreeEntry, type TreeLevel } from "./tree";
