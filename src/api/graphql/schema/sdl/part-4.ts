export const SDL_PART_4 = /* GraphQL */ `
  union RequestedReviewer = User | Team

  type ReviewRequest {
    requestedReviewer: RequestedReviewer
  }

  type ReviewRequestConnection {
    nodes: [ReviewRequest]
    totalCount: Int!
  }

  type Team {
    organization: Organization!
    name: String!
    slug: String!
  }

  type PullRequestReview {
    id: ID!
    author: User
    authorAssociation: CommentAuthorAssociation!
    submittedAt: DateTime
    body: String
    state: PullRequestReviewState!
    commit: Commit
    reactionGroups: [ReactionGroup!]!
  }

  type PullRequestReviewConnection {
    nodes: [PullRequestReview]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type PullRequestCommit {
    commit: Commit!
  }

  type PullRequestCommitConnection {
    nodes: [PullRequestCommit]
    totalCount: Int!
  }

  type PullRequestReviewComment {
    id: ID!
    databaseId: Int!
    url: URI!
    body: String!
    bodyHTML: HTML!
    path: String!
    line: Int
    startLine: Int
    originalLine: Int
    originalStartLine: Int
    side: DiffSide
    # Not answered: a hunk needs the diff the comment was written against, and Korrekt
    # stores the anchor instead. Empty says so rather than inventing context.
    diffHunk: String!
    state: PullRequestReviewCommentState!
    replyTo: PullRequestReviewComment
    pullRequestReview: PullRequestReview
    author: User
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type StatusCheckRollup {
    contexts(first: Int, after: String): StatusCheckRollupContextConnection!
  }

  union StatusCheckRollupContext = StatusContext | CheckRun

  type StatusContextConnection {
    nodes: [StatusCheckRollupContext]
    pageInfo: PageInfo!
  }

  type StatusCheckRollupContextConnection {
    nodes: [StatusCheckRollupContext]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type StatusContext {
    context: String!
    state: StatusState!
    targetUrl: URI
    createdAt: DateTime
    description: String
    isRequired(pullRequestId: ID): Boolean!
  }

  type CheckRun {
    name: String!
    checkSuite: CheckSuite
    status: CheckStatusState!
    conclusion: CheckConclusionState
    startedAt: DateTime
    completedAt: DateTime
    detailsUrl: URI
    isRequired(pullRequestId: ID): Boolean!
  }

  enum StatusState {
    EXPECTED
    ERROR
    FAILURE
    PENDING
    SUCCESS
  }

  enum CheckStatusState {
    QUEUED
    IN_PROGRESS
    COMPLETED
    WAITING
    REQUESTED
    PENDING
  }

  type CheckSuite {
    workflowRun: WorkflowRun
  }

  type WorkflowRun {
    workflow: Workflow
  }

  type Workflow {
    name: String!
  }

  enum CheckConclusionState {
    ACTION_REQUIRED
    TIMED_OUT
    CANCELLED
    FAILURE
    SUCCESS
    NEUTRAL
    SKIPPED
    STALE
  }

  type PullRequestEdge {
    cursor: String!
    node: PullRequest
  }

  enum MergeableState {
    MERGEABLE
    CONFLICTING
    UNKNOWN
  }

  enum PullRequestReviewDecision {
    APPROVED
    CHANGES_REQUESTED
    REVIEW_REQUIRED
  }

  type PullRequestConnection {
    nodes: [PullRequest]
    edges: [PullRequestEdge]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  input CreatePullRequestInput {
    repositoryId: ID!
    baseRefName: String!
    headRefName: String!
    # The head's repository when the branch is in another repository. gh pr create --head
    # owner:branch puts the owner in headRefName; a client that names the repository uses this.
    headRepositoryId: ID
    title: String!
    body: String
    draft: Boolean
    maintainerCanModify: Boolean
    clientMutationId: String
  }

  type CreatePullRequestPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input ClosePullRequestInput {
    pullRequestId: ID!
    clientMutationId: String
  }

  type ClosePullRequestPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input ReopenPullRequestInput {
    pullRequestId: ID!
    clientMutationId: String
  }

  type ReopenPullRequestPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input MergePullRequestInput {
    pullRequestId: ID!
    mergeMethod: PullRequestMergeMethod!
    commitHeadline: String
    commitBody: String
    expectedHeadOid: GitObjectID
    clientMutationId: String
  }

  type MergePullRequestPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input MarkPullRequestReadyForReviewInput {
    pullRequestId: ID!
    clientMutationId: String
  }

  type MarkPullRequestReadyForReviewPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input ConvertPullRequestToDraftInput {
    pullRequestId: ID!
    clientMutationId: String
  }

  type ConvertPullRequestToDraftPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input AddPullRequestReviewInput {
    pullRequestId: ID!
    body: String
    event: PullRequestReviewEvent
    comments: [DraftPullRequestReviewComment]
    clientMutationId: String
  }

  input DraftPullRequestReviewComment {
    path: String!
    body: String!
    line: Int
    side: DiffSide
  }

  type AddPullRequestReviewPayload {
    pullRequestReview: PullRequestReview
    clientMutationId: String
  }
`;
