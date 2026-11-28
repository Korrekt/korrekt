export const SDL_PART_1 = /* GraphQL */ `
  scalar DateTime
  scalar URI
  scalar HTML
  scalar GitSSHRemote
  scalar GitObjectID

  enum RepositoryPrivacy {
    PUBLIC
    PRIVATE
  }

  enum RepositoryVisibility {
    PUBLIC
    PRIVATE
    INTERNAL
  }

  enum RepositoryOrderField {
    CREATED_AT
    UPDATED_AT
    PUSHED_AT
    NAME
  }

  enum OrderDirection {
    ASC
    DESC
  }

  enum RepositoryAffiliation {
    OWNER
    COLLABORATOR
    ORGANIZATION_MEMBER
  }

  enum RepositoryPermission {
    ADMIN
    MAINTAIN
    WRITE
    TRIAGE
    READ
  }

  input RepositoryOrder {
    field: RepositoryOrderField!
    direction: OrderDirection!
  }

  interface Node {
    id: ID!
  }

  interface RepositoryOwner {
    id: ID!
    login: String!
    avatarUrl(size: Int): URI!
    url: URI!
    resourcePath: String!
    repositories(
      first: Int
      after: String
      privacy: RepositoryPrivacy
      isFork: Boolean
      ownerAffiliations: [RepositoryAffiliation]
      orderBy: RepositoryOrder
    ): RepositoryConnection!
  }

  # What a review comment's author is typed as, because the extension spreads both the User
  # and the Organization fragment on it: a login Korrekt knows only as an account is either.
  interface Actor {
    login: String!
    avatarUrl(size: Int): URI!
    url: URI!
  }

  type User implements Node & RepositoryOwner & Actor {
    id: ID!
    login: String!
    name: String
    email: String
    avatarUrl(size: Int): URI!
    url: URI!
    resourcePath: String!
    isViewer: Boolean!
    repositories(
      first: Int
      after: String
      privacy: RepositoryPrivacy
      isFork: Boolean
      ownerAffiliations: [RepositoryAffiliation]
      orderBy: RepositoryOrder
    ): RepositoryConnection!
    # gh org list asks for this to fill its table.
    organizations(first: Int, after: String): OrganizationConnection!
  }

  type OrganizationConnection {
    nodes: [Organization]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type Organization implements Node & RepositoryOwner & Actor {
    id: ID!
    login: String!
    name: String
    # Asked for by the same fragments; an organisation has nobody's address, so this is
    # null unless the reader is that account.
    email: String
    avatarUrl(size: Int): URI!
    url: URI!
    resourcePath: String!
    repositories(
      first: Int
      after: String
      privacy: RepositoryPrivacy
      isFork: Boolean
      ownerAffiliations: [RepositoryAffiliation]
      orderBy: RepositoryOrder
    ): RepositoryConnection!
  }

  type PageInfo {
    hasNextPage: Boolean!
    hasPreviousPage: Boolean!
    endCursor: String
    startCursor: String
  }

  type RepositoryConnection {
    nodes: [Repository]
    edges: [RepositoryEdge]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type RepositoryEdge {
    cursor: String!
    node: Repository
  }

  type Repository implements Node {
    id: ID!
    name: String!
    nameWithOwner: String!
    owner: RepositoryOwner!
    description: String
    homepageUrl: URI
    isPrivate: Boolean!
    isFork: Boolean!
    isArchived: Boolean!
    isInOrganization: Boolean!
    isEmpty: Boolean!
    visibility: RepositoryVisibility!
    createdAt: DateTime!
    updatedAt: DateTime!
    pushedAt: DateTime
    url: URI!
    sshUrl: GitSSHRemote!
    resourcePath: String!
    defaultBranchRef: Ref
    viewerPermission: RepositoryPermission
    viewerCanAdminister: Boolean!
    hasIssuesEnabled: Boolean!
    hasWikiEnabled: Boolean!
    hasProjectsEnabled: Boolean!
    stargazerCount: Int!
    forkCount: Int!
    issueCount: Int!
    openIssueCount: Int!
    pullRequestCount: Int!
    openPullRequestCount: Int!
    diskUsage: Int
    primaryLanguage: Language
    languages(first: Int, after: String): LanguageConnection!
    licenseInfo: License
    latestRelease: Release
    # gh release list reads this connection, newest first by default.
    release(tagName: String!): Release
    releases(first: Int, after: String, orderBy: ReleaseOrder): ReleaseConnection!
    parent: Repository
    mergeCommitAllowed: Boolean!
    rebaseMergeAllowed: Boolean!
    squashMergeAllowed: Boolean!
    # gh repo view --json asks this; REST answers it too. A merge never deletes the head
    # branch here — only closing a proposal deletes its branch (0056).
    deleteBranchOnMerge: Boolean!
    issues(
      first: Int
      after: String
      orderBy: IssueOrder
      states: [IssueState!]
      filterBy: IssueFilters
    ): IssueConnection!
    issue(number: Int!): Issue
    issueOrPullRequest(number: Int!): IssueOrPullRequest
    pullRequests(
      first: Int
      after: String
      states: [PullRequestState!]
      baseRefName: String
      headRefName: String
      orderBy: IssueOrder
    ): PullRequestConnection!
    pullRequest(number: Int!): PullRequest
    object(expression: String!): GitObject
    ref(qualifiedName: String!): Ref
    repositoryTopics(first: Int): RepositoryTopicConnection!
    # gh resolves label names against the repository before adding one to a pull or issue.
    labels(first: Int, after: String, orderBy: LabelOrder, query: String): LabelConnection!
    # gh validates an --add-assignee login against this. There is no user table (D3), so it
    # cannot enumerate who is assignable; it can only accept the login it is asked about.
    assignableUsers(first: Int, after: String, query: String): UserConnection!
  }

  type Language {
    name: String!
    color: String
  }

  type LanguageConnection {
    edges: [LanguageEdge]
    nodes: [Language]
    totalCount: Int!
    totalSize: Int!
    pageInfo: PageInfo!
  }

  type LanguageEdge {
    cursor: String!
    node: Language!
    size: Int!
  }

  type License {
    key: String!
    name: String!
    nickname: String
    spdxId: String
  }

  type ReleaseConnection {
    nodes: [Release]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  input ReleaseOrder {
    field: ReleaseOrderField!
    direction: OrderDirection!
  }
`;
