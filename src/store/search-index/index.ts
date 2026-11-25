/**
 * The issue/pull candidate index (0023, 0070).
 *
 * Split into the write-side text indexer, the candidate lookup and the rebuild; this
 * barrel is the module the rest of the application imports.
 */

export {
  searchIndexedComments,
  searchIssueCandidates,
  type IndexedComment,
  type IssueCandidateInput,
  type ScopeCandidates,
} from "./candidates";
export {
  countSearchIndex,
  rebuildSearchIndex,
  rebuildSearchIndexStatements,
  type SearchIndexCounts,
} from "./rebuild";
export {
  commentTextIndex,
  issueTextIndex,
  pullTextIndex,
  reviewCommentTextIndex,
  type SearchField,
  type TextIndexer,
} from "./text-index";
