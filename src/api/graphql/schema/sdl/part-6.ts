export const SDL_PART_6 = /* GraphQL */ `
  # Review conversations (0100): a thread is the root comment and its replies, so nothing
  # here is a stored object and the id names the root.
  type PullRequestReviewThread {
    id: ID!
    isResolved: Boolean!
    # Not answered: deciding it needs the diff the anchor is checked against.
    isOutdated: Boolean!
    path: String!
    line: Int
    startLine: Int
    # The anchor does not move (0100), so the original line is the line.
    originalLine: Int
    originalStartLine: Int
    # Every thread here is a line comment: Korrekt has no file-level review comment (0100).
    subjectType: PullRequestReviewThreadSubjectType!
    diffSide: DiffSide!
    viewerCanResolve: Boolean!
    viewerCanUnresolve: Boolean!
    viewerCanReply: Boolean!
    resolvedBy: User
    comments(first: Int, after: String): PullRequestReviewCommentConnection!
  }

  type PullRequestReviewThreadConnection {
    nodes: [PullRequestReviewThread]
    edges: [PullRequestReviewThreadEdge]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type PullRequestReviewThreadEdge {
    cursor: String!
    node: PullRequestReviewThread
  }

  type PullRequestReviewCommentConnection {
    nodes: [PullRequestReviewComment]
    edges: [PullRequestReviewCommentEdge]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type PullRequestReviewCommentEdge {
    cursor: String!
    node: PullRequestReviewComment
  }

  enum PullRequestReviewCommentState {
    PENDING
    SUBMITTED
  }

  # GitHub's two thread anchors. FILE exists so a client reading the enum finds the value
  # it compares against; nothing here produces it, because a comment without a line is
  # refused (0101).
  enum PullRequestReviewThreadSubjectType {
    FILE
    LINE
  }

  input AddPullRequestReviewThreadInput {
    body: String!
    pullRequestId: ID
    # Accepted for the shape's sake; a pending review is not a thing Korrekt stores.
    pullRequestReviewId: ID
    path: String!
    line: Int
    side: DiffSide
    startLine: Int
    startSide: DiffSide
    clientMutationId: String
  }

  type AddPullRequestReviewThreadPayload {
    thread: PullRequestReviewThread
    clientMutationId: String
  }

  input AddPullRequestReviewThreadReplyInput {
    body: String!
    pullRequestReviewId: ID
    pullRequestReviewThreadId: ID!
    clientMutationId: String
  }

  type AddPullRequestReviewThreadReplyPayload {
    comment: PullRequestReviewComment
    clientMutationId: String
  }

  input ResolveReviewThreadInput {
    threadId: ID!
    clientMutationId: String
  }

  type ResolveReviewThreadPayload {
    thread: PullRequestReviewThread
    clientMutationId: String
  }

  input UnresolveReviewThreadInput {
    threadId: ID!
    clientMutationId: String
  }

  type UnresolveReviewThreadPayload {
    thread: PullRequestReviewThread
    clientMutationId: String
  }
`;
