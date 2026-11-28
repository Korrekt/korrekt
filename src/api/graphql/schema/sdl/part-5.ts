export const SDL_PART_5 = /* GraphQL */ `
  input AddPullRequestReviewCommentInput {
    pullRequestId: ID!
    body: String!
    path: String!
    line: Int
    side: DiffSide
    inReplyTo: ID
    clientMutationId: String
  }

  type AddPullRequestReviewCommentPayload {
    comment: PullRequestReviewComment
    clientMutationId: String
  }

  input RequestReviewsInput {
    pullRequestId: ID!
    userIds: [ID!]
    teamIds: [ID!]
    union: Boolean
    clientMutationId: String
  }

  type RequestReviewsPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  input UpdatePullRequestInput {
    pullRequestId: ID!
    title: String
    body: String
    baseRefName: String
    # gh sets both of these through this mutation rather than the labelable ones, so the
    # shape has to accept them or gh pr edit --add-label / --add-assignee cannot work.
    assigneeIds: [ID!]
    labelIds: [ID!]
    clientMutationId: String
  }

  type UpdatePullRequestPayload {
    pullRequest: PullRequest
    clientMutationId: String
  }

  union IssueOrPullRequest = Issue | PullRequest

  type IssueEdge {
    cursor: String!
    node: Issue
  }

  type IssueConnection {
    nodes: [Issue]
    edges: [IssueEdge]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  input CreateRepositoryInput {
    name: String!
    description: String
    homepageUrl: URI
    visibility: RepositoryVisibility!
    ownerId: ID
    hasIssuesEnabled: Boolean
    hasWikiEnabled: Boolean
    clientMutationId: String
  }

  type CreateRepositoryPayload {
    repository: Repository
    clientMutationId: String
  }

  input CreateIssueInput {
    repositoryId: ID!
    title: String!
    body: String
    assigneeIds: [ID!]
    labelIds: [ID!]
    milestoneId: ID
    projectIds: [ID!]
    clientMutationId: String
  }

  type CreateIssuePayload {
    issue: Issue
    clientMutationId: String
  }

  input AddCommentInput {
    subjectId: ID!
    body: String!
    clientMutationId: String
  }

  type AddCommentPayload {
    commentEdge: IssueCommentEdge
    clientMutationId: String
  }

  input CloseIssueInput {
    issueId: ID!
    stateReason: IssueStateReason
    clientMutationId: String
  }

  type CloseIssuePayload {
    issue: Issue
    clientMutationId: String
  }

  input DeleteIssueInput {
    issueId: ID!
    clientMutationId: String
  }

  type DeleteIssuePayload {
    repository: Repository
    clientMutationId: String
  }

  input LockLockableInput {
    lockableId: ID!
    lockReason: LockReason
    clientMutationId: String
  }

  type LockLockablePayload {
    lockedRecord: Lockable
    clientMutationId: String
  }

  input UnlockLockableInput {
    lockableId: ID!
    clientMutationId: String
  }

  type UnlockLockablePayload {
    unlockedRecord: Lockable
    clientMutationId: String
  }

  input ReopenIssueInput {
    issueId: ID!
    clientMutationId: String
  }

  type ReopenIssuePayload {
    issue: Issue
    clientMutationId: String
  }

  input UpdateIssueInput {
    id: ID!
    title: String
    body: String
    state: IssueState
    stateReason: IssueStateReason
    # Null is Untriaged (0114): it clears the status, because absence is the untriaged column.
    status: IssueStatus
    assigneeIds: [ID!]
    labelIds: [ID!]
    milestoneId: ID
    clientMutationId: String
  }

  type UpdateIssuePayload {
    issue: Issue
    clientMutationId: String
  }

  input AddLabelsToLabelableInput {
    labelableId: ID!
    labelIds: [ID!]!
    clientMutationId: String
  }

  type AddLabelsToLabelablePayload {
    labelable: Labelable
    clientMutationId: String
  }

  input RemoveLabelsFromLabelableInput {
    labelableId: ID!
    labelIds: [ID!]!
    clientMutationId: String
  }

  type RemoveLabelsFromLabelablePayload {
    labelable: Labelable
    clientMutationId: String
  }

  input AddAssigneesToAssignableInput {
    assignableId: ID!
    assigneeIds: [ID!]!
    clientMutationId: String
  }

  type AddAssigneesToAssignablePayload {
    assignable: Assignable
    clientMutationId: String
  }

  input RemoveAssigneesFromAssignableInput {
    assignableId: ID!
    assigneeIds: [ID!]!
    clientMutationId: String
  }

  type RemoveAssigneesFromAssignablePayload {
    assignable: Assignable
    clientMutationId: String
  }

  type Mutation {
    createRepository(input: CreateRepositoryInput!): CreateRepositoryPayload
    createPullRequest(input: CreatePullRequestInput!): CreatePullRequestPayload
    closePullRequest(input: ClosePullRequestInput!): ClosePullRequestPayload
    reopenPullRequest(input: ReopenPullRequestInput!): ReopenPullRequestPayload
    mergePullRequest(input: MergePullRequestInput!): MergePullRequestPayload
    markPullRequestReadyForReview(
      input: MarkPullRequestReadyForReviewInput!
    ): MarkPullRequestReadyForReviewPayload
    convertPullRequestToDraft(
      input: ConvertPullRequestToDraftInput!
    ): ConvertPullRequestToDraftPayload
    addPullRequestReview(input: AddPullRequestReviewInput!): AddPullRequestReviewPayload
    addPullRequestReviewComment(
      input: AddPullRequestReviewCommentInput!
    ): AddPullRequestReviewCommentPayload
    addPullRequestReviewThread(
      input: AddPullRequestReviewThreadInput!
    ): AddPullRequestReviewThreadPayload
    addPullRequestReviewThreadReply(
      input: AddPullRequestReviewThreadReplyInput!
    ): AddPullRequestReviewThreadReplyPayload
    resolveReviewThread(input: ResolveReviewThreadInput!): ResolveReviewThreadPayload
    unresolveReviewThread(input: UnresolveReviewThreadInput!): UnresolveReviewThreadPayload
    requestReviews(input: RequestReviewsInput!): RequestReviewsPayload
    updatePullRequest(input: UpdatePullRequestInput!): UpdatePullRequestPayload
    createIssue(input: CreateIssueInput!): CreateIssuePayload
    addComment(input: AddCommentInput!): AddCommentPayload
    closeIssue(input: CloseIssueInput!): CloseIssuePayload
    reopenIssue(input: ReopenIssueInput!): ReopenIssuePayload
    updateIssue(input: UpdateIssueInput!): UpdateIssuePayload
    addLabelsToLabelable(input: AddLabelsToLabelableInput!): AddLabelsToLabelablePayload
    removeLabelsFromLabelable(
      input: RemoveLabelsFromLabelableInput!
    ): RemoveLabelsFromLabelablePayload
    addAssigneesToAssignable(input: AddAssigneesToAssignableInput!): AddAssigneesToAssignablePayload
    removeAssigneesFromAssignable(
      input: RemoveAssigneesFromAssignableInput!
    ): RemoveAssigneesFromAssignablePayload
    deleteIssue(input: DeleteIssueInput!): DeleteIssuePayload
    lockLockable(input: LockLockableInput!): LockLockablePayload
    unlockLockable(input: UnlockLockableInput!): UnlockLockablePayload
  }

  enum SearchType {
    ISSUE
    REPOSITORY
    USER
  }

  union SearchResultItem = Issue | PullRequest | Repository

  type SearchResultItemEdge {
    cursor: String!
    node: SearchResultItem
  }

  type SearchResultItemConnection {
    issueCount: Int!
    nodes: [SearchResultItem]
    edges: [SearchResultItemEdge]
    pageInfo: PageInfo!
  }

  type Query {
    viewer: User!
    search(
      query: String!
      type: SearchType!
      first: Int = 10
      after: String
    ): SearchResultItemConnection!
    repositoryOwner(login: String!): RepositoryOwner
    # gh org list starts here rather than at the viewer.
    user(login: String!): User
    repository(owner: String!, name: String!): Repository
    node(id: ID!): Node
  }
`;
