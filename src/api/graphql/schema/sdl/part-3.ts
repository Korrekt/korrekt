export const SDL_PART_3 = /* GraphQL */ `
  type ReactionGroupUsers {
    totalCount: Int!
  }

  # What a subject may carry reactions, which is the interface the extension's Reactable
  # fragment is declared on; every type below that has reactionGroups implements it.
  interface Reactable {
    reactionGroups: [ReactionGroup!]!
  }

  type ReactionGroup {
    content: ReactionContent!
    users: ReactionGroupUsers!
    viewerHasReacted: Boolean!
    reactors(first: Int): ReactorConnection!
  }

  type ReactorConnection {
    nodes: [Reactor]
    totalCount: Int!
  }

  # The accounts a reaction may belong to here. GitHub also names Bot and Mannequin; Korrekt
  # has no such records (0003).
  union Reactor = User | Organization

  type Project {
    name: String!
  }

  type ProjectColumn {
    name: String!
  }

  type ProjectCard {
    project: Project
    column: ProjectColumn
  }

  type ProjectCardConnection {
    nodes: [ProjectCard]
    totalCount: Int!
  }

  # gh reads project items as well as project cards when it loads a pull request to edit
  # one (gh pr edit). Korrekt implements no projects (D45: a tool neither git nor gh needs),
  # so the connection is empty — but it must exist, or the whole command fails on a missing
  # field instead of reporting no project items.
  type PullRequestChangedFileConnection {
    nodes: [PullRequestChangedFile]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  enum PullRequestFileChangeType {
    ADDED
    MODIFIED
    DELETED
    RENAMED
    COPIED
    CHANGED
  }

  type PullRequestChangedFile {
    path: String!
    # Enroute's DiffCommit reports an old and a new object id per path, and nothing about
    # renames or copies, so those two values are never produced: a rename arrives as a
    # deletion plus an addition, which is what the diff actually says.
    changeType: PullRequestFileChangeType!
    # Null, not zero, when the file was not measured: the same renderer REST uses stops at
    # a file and byte budget, and past that point a number would be invented.
    additions: Int
    deletions: Int
    changes: Int
  }

  type ProjectV2ItemConnection {
    nodes: [ProjectV2Item]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type ProjectV2Item {
    id: ID!
    project: ProjectV2!
    status: ProjectV2ItemFieldValue
    # The alias gh actually asks for: status is read as fieldValueByName(name: "Status").
    fieldValueByName(name: String!): ProjectV2ItemFieldValue
  }

  type ProjectV2 {
    id: ID!
    title: String!
  }

  union ProjectV2ItemFieldValue = ProjectV2ItemFieldSingleSelectValue

  type ProjectV2ItemFieldSingleSelectValue {
    optionId: String
    name: String
  }

  type IssueComment implements Node & Reactable {
    id: ID!
    url: URI!
    viewerDidAuthor: Boolean!
    body: String!
    author: User
    authorAssociation: CommentAuthorAssociation!
    createdAt: DateTime!
    updatedAt: DateTime!
    includesCreatedEdit: Boolean!
    isMinimized: Boolean!
    minimizedReason: String
    reactionGroups: [ReactionGroup!]!
  }

  type IssueCommentEdge {
    node: IssueComment
  }

  type IssueCommentConnection {
    nodes: [IssueComment]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  enum LockReason {
    OFF_TOPIC
    TOO_HEATED
    RESOLVED
    SPAM
  }

  interface Lockable {
    locked: Boolean!
    activeLockReason: LockReason
  }

  type Issue implements Node & Lockable & Reactable {
    id: ID!
    number: Int!
    title: String!
    body: String!
    url: URI!
    state: IssueState!
    stateReason: IssueStateReason
    status: IssueStatus
    createdAt: DateTime!
    updatedAt: DateTime!
    closedAt: DateTime
    author: User
    editor: User
    milestone: Milestone
    assignees(first: Int, after: String): UserConnection!
    labels(first: Int, after: String): LabelConnection!
    comments(first: Int, last: Int, after: String, before: String): IssueCommentConnection!
    reactionGroups: [ReactionGroup!]!
    projectCards(first: Int): ProjectCardConnection!
    projectItems(first: Int, after: String): ProjectV2ItemConnection!
    locked: Boolean!
    activeLockReason: LockReason
    isPinned: Boolean!
    includesCreatedEdit: Boolean!
    viewerDidAuthor: Boolean!
    repository: Repository!
    resourcePath: String!
  }

  enum PullRequestMergeMethod {
    MERGE
    SQUASH
    REBASE
  }

  enum PullRequestReviewState {
    APPROVED
    CHANGES_REQUESTED
    COMMENTED
    DISMISSED
    PENDING
  }

  enum PullRequestReviewEvent {
    APPROVE
    REQUEST_CHANGES
    COMMENT
  }

  enum DiffSide {
    LEFT
    RIGHT
  }

  enum MergeStateStatus {
    BEHIND
    BLOCKED
    CLEAN
    DIRTY
    DRAFT
    HAS_HOOKS
    UNKNOWN
    UNSTABLE
  }

  type PullRequest implements Node & Lockable & Reactable {
    id: ID!
    number: Int!
    title: String!
    body: String!
    url: URI!
    state: IssueState!
    createdAt: DateTime!
    updatedAt: DateTime!
    closedAt: DateTime
    mergedAt: DateTime
    mergedBy: User
    mergeCommit: Commit
    isDraft: Boolean!
    merged: Boolean!
    mergeable: MergeableState!
    mergeStateStatus: MergeStateStatus!
    reviewDecision: PullRequestReviewDecision
    maintainerCanModify: Boolean!
    isCrossRepository: Boolean!
    additions: Int!
    deletions: Int!
    changedFiles: Int!
    author: User
    editor: User
    baseRefName: String!
    headRefName: String!
    baseRef: Ref!
    headRef: Ref!
    headRefOid: GitObjectID!
    baseRefOid: GitObjectID!
    headRepositoryOwner: RepositoryOwner
    headRepository: Repository
    autoMergeRequest: AutoMergeRequest
    milestone: Milestone
    assignees(first: Int, after: String): UserConnection!
    labels(first: Int, after: String): LabelConnection!
    comments(first: Int, last: Int, after: String, before: String): IssueCommentConnection!
    reactionGroups: [ReactionGroup!]!
    projectCards(first: Int): ProjectCardConnection!
    projectItems(first: Int, after: String): ProjectV2ItemConnection!
    # gh pr view --json files reads this; the REST files route computes the same diff.
    files(first: Int, after: String): PullRequestChangedFileConnection!
    reviewRequests(first: Int): ReviewRequestConnection!
    reviews(first: Int, last: Int, after: String): PullRequestReviewConnection!
    latestReviews(first: Int): PullRequestReviewConnection!
    commits(first: Int, last: Int): PullRequestCommitConnection!
    # The VS Code pull-request extension reads review conversations from here (0100).
    reviewThreads(first: Int, after: String): PullRequestReviewThreadConnection!
    statusCheckRollup: StatusCheckRollup
    locked: Boolean!
    activeLockReason: LockReason
    repository: Repository!
    resourcePath: String!
  }

  type AutoMergeRequest {
    authorEmail: String
    commitBody: String
    commitHeadline: String
    mergeMethod: PullRequestMergeMethod!
    enabledAt: DateTime
    enabledBy: User
  }
`;
