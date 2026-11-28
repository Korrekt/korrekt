export const SDL_PART_2 = /* GraphQL */ `
  enum ReleaseOrderField {
    CREATED_AT
    NAME
  }

  type Release {
    id: ID!
    # gh release list asks for these two; a release list without "is it the latest" and a
    # tag name cannot be rendered the way the command expects.
    isLatest: Boolean!
    tagName: String!
    name: String
    description: String
    isDraft: Boolean!
    isPrerelease: Boolean!
    createdAt: DateTime!
    publishedAt: DateTime
    url: URI!
    # gh release delete resolves a tag to this id before it issues the REST delete.
    databaseId: Int
  }

  # An issue and a pull request are both labelable and assignable, and GitHub declares these
  # as unions so one mutation serves both. Korrekt's pulls carry labels and assignees of
  # their own, so the union is real here rather than declared and unimplemented.
  union Labelable = Issue | PullRequest

  union Assignable = Issue | PullRequest

  interface GitObject {
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
  }

  type Commit implements GitObject & Node {
    id: ID!
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
    message: String!
    messageHeadline: String!
    # GitHub splits the subject from the body; Enroute hands the two over separately, so
    # the split is the substrate's own rather than a guess at where the blank line is.
    messageBody: String
    committedDate: DateTime!
    authoredDate: DateTime!
    author: GitActor
    committer: GitActor
    # gh pr view --json authors reads this. Only the commit's author is known here: the
    # Co-authored-by trailers GitHub also counts are prose in messageBody, not a field the
    # substrate decodes.
    authors(first: Int, after: String): GitActorConnection!
    tree: Tree
    parents(first: Int): CommitConnection!
    statusCheckRollup: StatusCheckRollup
    # 0086. A commit's signature, and whether it verified against a key someone registered.
    signature: GitSignature
  }

  type GitSignature {
    isValid: Boolean!
    # GitHub's field, always false here: nothing is signed by the forge itself.
    wasSignedByGitHub: Boolean!
    state: String!
    email: String!
    payload: String!
    signature: String!
    signer: User
  }

  type GitActorConnection {
    nodes: [GitActor]
    totalCount: Int!
  }

  type Tree implements GitObject {
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
    entries: [TreeEntry!]
  }

  type TreeEntry {
    name: String!
    path: String!
    type: String!
    # Enroute's ListTree names a path, a kind and an object id, and no file mode, so there
    # is nothing to report here. Null rather than a plausible 100644.
    mode: Int
    oid: GitObjectID
    object: GitObject
  }

  type Blob implements GitObject {
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
    byteSize: Int!
    isBinary: Boolean
    isTruncated: Boolean!
    text: String
  }

  type GitActor {
    name: String
    email: String
    date: DateTime
    user: User
  }

  type Ref {
    id: ID!
    name: String!
    prefix: String!
    target: GitObject
    repository: Repository!
    branchProtectionRule: BranchProtectionRule
  }

  type BranchProtectionRule {
    requiresStrictStatusChecks: Boolean!
    requiresApprovingReviews: Boolean!
    requiredApprovingReviewCount: Int
  }

  type CommitConnection {
    nodes: [Commit]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type RepositoryTopicConnection {
    nodes: [RepositoryTopic]
    totalCount: Int!
  }

  type RepositoryTopic {
    topic: Topic!
  }

  type Topic {
    id: ID!
    name: String!
  }

  enum IssueState {
    OPEN
    CLOSED
    MERGED
  }

  enum PullRequestState {
    OPEN
    CLOSED
    MERGED
  }

  enum IssueStateReason {
    COMPLETED
    NOT_PLANNED
    REOPENED
  }

  # The stage of work (0114), in board order. Null is Untriaged: an issue nobody has judged,
  # and it is absence rather than a value, so the word is not in this enum either.
  enum IssueStatus {
    NOT_NOW
    TODO
    IN_PROGRESS
    ON_HOLD
    IN_REVIEW
  }

  enum IssueOrderField {
    CREATED_AT
    UPDATED_AT
    COMMENTS
  }

  input IssueOrder {
    field: IssueOrderField!
    direction: OrderDirection!
  }

  enum LabelOrderField {
    CREATED_AT
    NAME
  }

  input LabelOrder {
    field: LabelOrderField!
    direction: OrderDirection!
  }

  input IssueFilters {
    assignee: String
    createdBy: String
    mentioned: String
    milestone: String
    since: DateTime
    # gh issue status sends states inside filterBy rather than beside it.
    states: [IssueState!]
  }

  enum MilestoneState {
    OPEN
    CLOSED
  }

  enum CommentAuthorAssociation {
    MEMBER
    OWNER
    COLLABORATOR
    CONTRIBUTOR
    NONE
  }

  enum ReactionContent {
    THUMBS_UP
    THUMBS_DOWN
    LAUGH
    HOORAY
    CONFUSED
    HEART
    ROCKET
    EYES
  }

  type UserConnection {
    nodes: [User]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type Label {
    id: ID!
    name: String!
    description: String
    color: String!
    url: URI!
  }

  type LabelConnection {
    nodes: [Label]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type Milestone {
    id: ID!
    number: Int!
    title: String!
    description: String
    dueOn: DateTime
    state: MilestoneState!
  }
`;
