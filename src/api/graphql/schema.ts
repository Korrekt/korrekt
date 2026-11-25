import {
  buildSchema,
  graphql,
  GraphQLScalarType,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLUnionType,
  type GraphQLResolveInfo,
} from "graphql";

import type { TokenClaims } from "../../enroute/hooks/token";
import type {
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
  PullRecord,
  ReleaseRecord,
  RepoStore,
  RepositoryMeta,
  ReviewRecord,
  TeamRecord,
} from "../../store/types";
import { reactionsFor, summariseReactions } from "../../store/reactions";
import { visibilityOf } from "../../store/types";
import { ConflictError } from "../../store/jsonl";
import { createPullRequestTrigger } from "../../ci/trigger";
import { notify } from "../../policy/notifications";
import { MergeRefused, squashMerge } from "../../policy/merge";
import {
  mergeability,
  mergePullRequest,
  resolvePullHead,
  type MergeabilityStatus,
} from "../v3/pulls";
import { createRepositoryRecord } from "../v3/repos";
import { verifyCommit } from "../v3/signing-keys";
import { deleteProposalBranch, isProposalRef, proposalRef } from "../../policy/proposals";
import { listTreeBlobs } from "../../enroute/git/tree";
import {
  actorFromClaims,
  canRead,
  canWrite,
  commitMessage,
  htmlUrl,
  iso,
  metaFor,
  nodeId,
  numericId,
  ownerOf,
  readCommit,
  resolveRef,
  type ApiDeps,
} from "../v3/helpers";
import { renderChanges } from "../v3/diffs";
import type { EnrouteCommit, FileChange } from "../../enroute/api/objects";

/**
 * The GraphQL subset `gh` actually asks for.
 *
 * `gh` builds queries from Go structs, so a stubbed response is impossible
 * (D8). This schema is hand-written against GitHub's shape and grown by
 * capturing what a command sends.
 */

import { accessFromClaims, canAdminister, type Access } from "../../policy/access";
import {
  compareSubjects,
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  type SearchQuery,
  type SearchSubject,
} from "../../lib/search-query";

export interface GraphQLContext {
  deps: ApiDeps;
  claims: TokenClaims;
  /** Resolved from the claims and the store (D36), as in REST. */
  access?: Access;
}

/** The resolver's view of access, resolved on demand when the caller did not supply it. */
async function contextAccess(ctx: GraphQLContext): Promise<Access> {
  return ctx.access ?? accessFromClaims(ctx.deps.store, ctx.claims);
}

const SDL = /* GraphQL */ `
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

  type User implements Node & RepositoryOwner {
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

  type Organization implements Node & RepositoryOwner {
    id: ID!
    login: String!
    name: String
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

  type ReactionGroupUsers {
    totalCount: Int!
  }

  type ReactionGroup {
    content: ReactionContent!
    users: ReactionGroupUsers!
  }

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

  type IssueComment implements Node {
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

  type Issue implements Node & Lockable {
    id: ID!
    number: Int!
    title: String!
    body: String!
    url: URI!
    state: IssueState!
    stateReason: IssueStateReason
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

  type PullRequest implements Node & Lockable {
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
    url: URI!
    body: String!
    path: String!
    line: Int
    side: DiffSide
    author: User
    createdAt: DateTime!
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

interface RepoObject {
  id: string;
  key: string;
  name: string;
  nameWithOwner: string;
  ownerLogin: string;
  description: string | null;
  homepageUrl: string | null;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  isInOrganization: boolean;
  isEmpty: boolean;
  visibility: "PUBLIC" | "PRIVATE" | "INTERNAL";
  createdAt: string;
  updatedAt: string;
  pushedAt: string | null;
  url: string;
  sshUrl: string;
  resourcePath: string;
  defaultBranch: string;
  viewerPermission: "ADMIN" | "WRITE" | "READ";
  viewerCanAdminister: boolean;
  hasIssuesEnabled: boolean;
  hasWikiEnabled: boolean;
  hasProjectsEnabled: boolean;
  stargazerCount: number;
  forkCount: number;
  issueCount: number;
  openIssueCount: number;
  pullRequestCount: number;
  openPullRequestCount: number;
  diskUsage: number;
  mergeCommitAllowed: boolean;
  rebaseMergeAllowed: boolean;
  squashMergeAllowed: boolean;
  deleteBranchOnMerge: boolean;
  __typename: "Repository";
}

interface OwnerObject {
  id: string;
  login: string;
  name: string;
  email: string | null;
  url: string;
  resourcePath: string;
  isViewer: boolean;
  __typename: "User" | "Organization";
}

function cursorOf(offset: number): string {
  return new TextEncoder().encode(String(offset)).toBase64();
}

function releaseObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  release: ReleaseRecord,
  isLatest = false,
): Record<string, unknown> {
  return {
    __typename: "Release",
    id: nodeId("Release", `${repo.key}:${release.tagName}`),
    databaseId: numericId(`release:${repo.key}:${release.tagName}`),
    tagName: release.tagName,
    name: release.name || null,
    description: release.body || null,
    isDraft: release.draft,
    isPrerelease: release.prerelease,
    isLatest,
    createdAt: iso(release.createdAt),
    publishedAt: release.publishedAt ? iso(release.publishedAt) : null,
    url: `${ctx.deps.publicUrl}/${repo.key}/releases/tag/${release.tagName}`,
  };
}

function offsetOf(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const value = Number(new TextDecoder().decode(Uint8Array.fromBase64(cursor)));
    return Number.isInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

async function repoObject(
  ctx: GraphQLContext,
  meta: RepositoryMeta,
  repo: { lastPush?: number; defaultBranch: string },
): Promise<RepoObject> {
  const key = meta.key;
  const access = await contextAccess(ctx);
  const write = canWrite(access, key);
  // The same two answers REST puts in `permissions.push` and `permissions.admin` (0005),
  // from the one evaluator (D36). Reporting write as ADMIN told `gh` and every editor that
  // a collaborator could administer the repository.
  const administer = canAdminister(access, key);
  // Counts come from the projection, as in REST: one writer (D7), nothing to cache.
  const bucket = ctx.deps.store.repo(key);
  const issues = await bucket.issues.list();
  const pulls = await bucket.pulls.list();

  return {
    id: nodeId("Repository", key),
    key,
    name: key.split("/")[1] ?? key,
    nameWithOwner: key,
    ownerLogin: ownerOf(key),
    description: meta.description || null,
    homepageUrl: meta.homepage || null,
    isPrivate: visibilityOf(meta) !== "public",
    // No fork network (0049): the field is part of the schema `gh` asks for, so it answers
    // false rather than disappearing.
    isFork: false,
    isArchived: meta.archived,
    isInOrganization: ownerOf(key) !== ctx.claims.login,
    isEmpty: repo.lastPush === undefined,
    visibility: meta.private ? "PRIVATE" : "PUBLIC",
    createdAt: iso(meta.createdAt),
    updatedAt: iso(meta.updatedAt),
    pushedAt: repo.lastPush ? iso(repo.lastPush) : null,
    url: `${ctx.deps.publicUrl}/${key}`,
    sshUrl: "",
    resourcePath: `/${key}`,
    defaultBranch: meta.defaultBranch,
    viewerPermission: administer ? "ADMIN" : write ? "WRITE" : "READ",
    viewerCanAdminister: administer,
    hasIssuesEnabled: true,
    hasWikiEnabled: false,
    hasProjectsEnabled: false,
    stargazerCount: (await bucket.stars.list()).length,
    forkCount: 0,
    issueCount: issues.length,
    openIssueCount: issues.filter((issue) => issue.state === "open").length,
    pullRequestCount: pulls.length,
    openPullRequestCount: pulls.filter((pull) => pull.state === "open").length,
    diskUsage: 0,
    mergeCommitAllowed: false,
    rebaseMergeAllowed: false,
    squashMergeAllowed: true,
    deleteBranchOnMerge: false,
    __typename: "Repository",
  };
}

/** The login behind a `User`/`Organization` node id, or `undefined` when it is neither. */
function loginFromOwnerId(id: unknown): string | undefined {
  if (typeof id !== "string" || id === "") return undefined;
  try {
    const text = new TextDecoder().decode(Uint8Array.fromBase64(id));
    for (const kind of ["User", "Organization"]) {
      if (text.startsWith(kind) && text.length > kind.length) return text.slice(kind.length);
    }
  } catch {
    // Not the encoding this forge issues; the caller's own login is the right fallback.
  }
  return undefined;
}

function ownerObject(ctx: GraphQLContext, login: string): OwnerObject {
  const isViewer = login === ctx.claims.login;
  const isOrganization =
    !isViewer &&
    (ctx.claims.groups.some((group) => group.startsWith(`korrekt:${login}:`)) ||
      ctx.claims.groups.includes("korrekt:admin"));

  return {
    id: nodeId(isOrganization ? "Organization" : "User", login),
    login,
    name: login,
    email: isViewer ? (ctx.claims.email ?? null) : null,
    url: `${ctx.deps.publicUrl}/${login}`,
    resourcePath: `/${login}`,
    isViewer,
    __typename: isOrganization ? "Organization" : "User",
  };
}

async function repositoryObject(
  ctx: GraphQLContext,
  owner: string,
  name: string,
): Promise<RepoObject | undefined> {
  const key = `${owner}/${name}`;
  let repo;

  try {
    repo = await ctx.deps.enroute.getRepository(key);
  } catch {
    return undefined;
  }

  const meta = await metaFor(ctx.deps, key, repo, ctx.claims);
  if (!canRead(await contextAccess(ctx), key, meta)) return undefined;
  return repoObject(ctx, meta, repo);
}

async function connection(
  ctx: GraphQLContext,
  owner: string,
  args: {
    first?: number | null;
    after?: string | null;
    privacy?: "PUBLIC" | "PRIVATE" | null;
    orderBy?: { field: string; direction: string } | null;
  },
): Promise<Record<string, unknown>> {
  const first = Math.min(100, Math.max(1, args.first ?? 30));
  const offset = offsetOf(args.after);

  const items: Array<{ repo: RepoObject; sortKey: string | number }> = [];

  for (const key of ctx.deps.registry.keys()) {
    if (ownerOf(key) !== owner) continue;

    let repo;
    try {
      repo = await ctx.deps.enroute.getRepository(key);
    } catch {
      continue;
    }

    const meta = await metaFor(ctx.deps, key, repo, ctx.claims);
    if (!canRead(await contextAccess(ctx), key, meta)) continue;
    // GraphQL's enum has two values; the ladder folds into it here, not in the store.
    const state = visibilityOf(meta);
    if (args.privacy === "PUBLIC" && state !== "public") continue;
    if (args.privacy === "PRIVATE" && state === "public") continue;

    const object = await repoObject(ctx, meta, repo);
    const field = args.orderBy?.field ?? "PUSHED_AT";
    const sortKey =
      field === "NAME"
        ? key
        : field === "CREATED_AT"
          ? meta.createdAt
          : field === "UPDATED_AT"
            ? meta.updatedAt
            : (repo.lastPush ?? meta.updatedAt);

    items.push({ repo: object, sortKey });
  }

  const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
  items.sort((left, right) =>
    left.sortKey < right.sortKey ? -direction : left.sortKey > right.sortKey ? direction : 0,
  );

  const page = items.slice(offset, offset + first);
  const hasNextPage = offset + first < items.length;

  return {
    nodes: page.map((item) => item.repo),
    edges: page.map((item, index) => ({
      cursor: cursorOf(offset + index),
      node: item.repo,
    })),
    totalCount: items.length,
    pageInfo: {
      hasNextPage,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}

interface IssueObject {
  __typename: "Issue";
  id: string;
  key: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: "OPEN" | "CLOSED";
  stateReason: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  authorLogin: string;
  labels: LabelRecord[];
  assignees: string[];
  milestoneNumber?: number;
  locked: boolean;
  activeLockReason: string | null;
  repository: RepoObject;
  resourcePath: string;
}

interface CommentObject {
  __typename: "IssueComment";
  id: string;
  url: string;
  body: string;
  authorLogin: string;
  createdAt: string;
  updatedAt: string;
  /** Internal: what a reaction hangs off, and the repository it belongs to (0081). */
  key: string;
  commentId: string;
}

function decodeNode(id: string): { kind: string; rest: string } | undefined {
  let raw: string;
  try {
    raw = new TextDecoder().decode(Uint8Array.fromBase64(id));
  } catch {
    return undefined;
  }

  for (const kind of [
    "Repository",
    "IssueComment",
    "PullRequest",
    "Milestone",
    "Issue",
    "Label",
    "User",
    "Ref",
    "RepositoryTopic",
  ]) {
    if (raw.startsWith(kind)) return { kind, rest: raw.slice(kind.length) };
  }
  return undefined;
}

function userConnection(logins: string[]): Record<string, unknown> {
  return {
    nodes: logins.map((login) => ({
      __typename: "User",
      id: nodeId("User", login),
      login,
      name: login,
    })),
    totalCount: logins.length,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  };
}

function labelObject(
  ctx: GraphQLContext,
  key: string,
  label: LabelRecord,
): Record<string, unknown> {
  return {
    __typename: "Label",
    id: nodeId("Label", `${key}#${label.name}`),
    name: label.name,
    description: label.description || null,
    color: label.color,
    url: `${ctx.deps.publicUrl}/${key}/labels/${encodeURIComponent(label.name)}`,
  };
}

function labelConnection(
  ctx: GraphQLContext,
  key: string,
  labels: LabelRecord[],
  first?: number | null,
): Record<string, unknown> {
  const nodes = labels.slice(0, first ?? 100).map((label) => labelObject(ctx, key, label));
  return {
    nodes,
    totalCount: labels.length,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  };
}

function milestoneObject(ctx: GraphQLContext, key: string, milestone: MilestoneRecord) {
  return {
    __typename: "Milestone",
    id: nodeId("Milestone", `${key}#${milestone.number}`),
    number: milestone.number,
    title: milestone.title,
    description: milestone.description || null,
    dueOn: milestone.dueOn ? iso(milestone.dueOn) : null,
    state: milestone.state === "closed" ? "CLOSED" : "OPEN",
  };
}

/**
 * The board cards an issue or pull sits on (0085). Counts only in the schema's shape: a
 * card names its project and column, which is what `gh` prints for a project card.
 */
async function projectCardsFor(
  ctx: GraphQLContext,
  key: string,
  kind: "issue" | "pull",
  number: number,
): Promise<Record<string, unknown>> {
  const repo = ctx.deps.store.repo(key);
  const projects = await repo.projects.list();
  const cards = (await repo.projectCards.list()).filter(
    (card) => card.subjectKind === kind && card.subjectNumber === number,
  );
  // 0088: an issue may also sit on an organisation board, which lives in the instance-wide
  // collections with its own group. Both kinds answer, because both are cards on a board.
  const groupCards = (await ctx.deps.store.groupProjectCards.list()).filter(
    (card) => card.repository === key && card.subjectKind === kind && card.subjectNumber === number,
  );
  const groupProjects = await ctx.deps.store.groupProjects.list();
  const nodes = [...cards, ...groupCards].flatMap((card) => {
    const project =
      projects.find((candidate) => candidate.id === card.projectId) ??
      groupProjects.find((candidate) => candidate.id === card.projectId);
    if (!project) return [];
    const column = project.columns.find((candidate) => candidate.id === card.columnId);
    if (!column) return [];
    return [
      {
        project: { name: project.name },
        column: { name: column.name },
      },
    ];
  });
  return { nodes, totalCount: nodes.length };
}

/** The GraphQL spelling of each REST content (0081). */
const REACTION_ENUM: Record<string, string> = {
  "+1": "THUMBS_UP",
  "-1": "THUMBS_DOWN",
  laugh: "LAUGH",
  hooray: "HOORAY",
  confused: "CONFUSED",
  heart: "HEART",
  rocket: "ROCKET",
  eyes: "EYES",
};

/**
 * One `ReactionGroup` per content that somebody chose, counts only — which is what the
 * schema declares and what `gh pr view --json reactionGroups` prints.
 */
async function reactionGroups(
  ctx: GraphQLContext,
  key: string,
  kind: "issue" | "comment",
  subjectNumber?: number,
  commentId?: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await reactionsFor(ctx.deps.store.repo(key), kind, subjectNumber ?? 0, commentId);
  const summary = summariseReactions(rows);
  return Object.entries(summary)
    .filter(([content, count]) => content !== "total_count" && count > 0)
    .map(([content, count]) => ({
      content: REACTION_ENUM[content],
      users: { totalCount: count },
      viewerHasReacted: rows.some(
        (row) => row.login === ctx.claims.login && row.content === content,
      ),
    }));
}

function commentObject(
  ctx: GraphQLContext,
  key: string,
  comment: {
    id: string;
    body: string;
    author: { login: string };
    createdAt: number;
    updatedAt: number;
    subjectNumber?: number;
  },
): CommentObject {
  return {
    __typename: "IssueComment",
    id: nodeId("IssueComment", `${key}#${comment.id}`),
    url: `${ctx.deps.publicUrl}/${key}/issues/${comment.subjectNumber ?? ""}#issuecomment-${comment.id}`,
    body: comment.body,
    authorLogin: comment.author.login,
    createdAt: iso(comment.createdAt),
    updatedAt: iso(comment.updatedAt),
    key,
    commentId: comment.id,
  };
}

function commentConnection(
  ctx: GraphQLContext,
  key: string,
  comments: Array<{
    id: string;
    body: string;
    author: { login: string };
    createdAt: number;
    updatedAt: number;
  }>,
  args: { first?: number | null; last?: number | null },
): Record<string, unknown> {
  const total = comments.length;
  let page = comments;
  if (args.last != null) page = comments.slice(Math.max(0, total - args.last));
  else if (args.first != null) page = comments.slice(0, args.first);

  return {
    nodes: page.map((comment) => commentObject(ctx, key, comment)),
    totalCount: total,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  };
}

async function issueObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  issue: IssueRecord,
  storeRepo: RepoStore,
): Promise<IssueObject> {
  const labels = await Promise.all(
    issue.labels.map(async (name) => {
      const stored = await storeRepo.labels.get(name);
      return stored ?? { id: name, name, color: "ededed", description: "", version: 1 };
    }),
  );

  return {
    __typename: "Issue",
    id: nodeId("Issue", `${repo.key}#${issue.number}`),
    key: repo.key,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    url: `${ctx.deps.publicUrl}/${repo.key}/issues/${issue.number}`,
    state: issue.state === "closed" ? "CLOSED" : "OPEN",
    stateReason: null,
    createdAt: iso(issue.createdAt),
    updatedAt: iso(issue.updatedAt),
    closedAt: issue.closedAt ? iso(issue.closedAt) : null,
    authorLogin: issue.author.login,
    labels,
    assignees: issue.assignees,
    ...(issue.milestone !== undefined ? { milestoneNumber: issue.milestone } : {}),
    locked: issue.locked,
    activeLockReason: null,
    repository: repo,
    resourcePath: `/${repo.key}/issues/${issue.number}`,
  };
}

async function issueConnection(
  ctx: GraphQLContext,
  repo: RepoObject,
  args: {
    first?: number | null;
    after?: string | null;
    orderBy?: { field: string; direction: string } | null;
    states?: Array<"OPEN" | "CLOSED"> | null;
    filterBy?: {
      assignee?: string | null;
      createdBy?: string | null;
      mentioned?: string | null;
      milestone?: string | null;
      since?: string | null;
      states?: Array<"OPEN" | "CLOSED"> | null;
    } | null;
  },
): Promise<Record<string, unknown>> {
  const storeRepo = ctx.deps.store.repo(repo.key);
  const first = Math.min(100, Math.max(1, args.first ?? 30));
  const offset = offsetOf(args.after);
  let items = await storeRepo.issues.list();

  if (args.states && args.states.length > 0) {
    const states = new Set(args.states.map((state) => (state === "CLOSED" ? "closed" : "open")));
    items = items.filter((issue) => states.has(issue.state));
  }
  if (args.filterBy?.assignee) {
    items = items.filter((issue) => issue.assignees.includes(args.filterBy?.assignee ?? ""));
  }
  const filterStates = args.filterBy?.states ?? args.states;
  if (filterStates && filterStates.length > 0) {
    const states = new Set(filterStates.map((state) => (state === "CLOSED" ? "closed" : "open")));
    items = items.filter((issue) => states.has(issue.state));
  }
  if (args.filterBy?.createdBy) {
    items = items.filter((issue) => issue.author.login === args.filterBy?.createdBy);
  }
  if (args.filterBy?.mentioned) {
    // What a mention is, is already decided once in the search parser: the body and the
    // thread, never the author's own words (D27's subject shape).
    const login = args.filterBy.mentioned.toLowerCase();
    items = items.filter((issue) => {
      if (issue.author.login.toLowerCase() === login) return false;
      return mentionedLogins(issue.body).some((name) => name.toLowerCase() === login);
    });
  }
  if (args.filterBy?.milestone) {
    const number = Number(args.filterBy.milestone);
    items = items.filter((issue) =>
      args.filterBy?.milestone === "none"
        ? issue.milestone === undefined
        : issue.milestone === number,
    );
  }
  if (args.filterBy?.since) {
    const since = Math.floor(new Date(args.filterBy.since).getTime() / 1000);
    items = items.filter((issue) => issue.updatedAt >= since);
  }

  const fieldName = args.orderBy?.field ?? "CREATED_AT";
  const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
  items.sort((left, right) => {
    const key =
      fieldName === "UPDATED_AT"
        ? left.updatedAt - right.updatedAt
        : fieldName === "COMMENTS"
          ? left.commentCount - right.commentCount
          : left.createdAt - right.createdAt;
    return key === 0 ? 0 : key > 0 ? direction : -direction;
  });

  const page = items.slice(offset, offset + first);
  const hasNextPage = offset + first < items.length;

  return {
    nodes: await Promise.all(page.map((issue) => issueObject(ctx, repo, issue, storeRepo))),
    edges: await Promise.all(
      page.map(async (issue, index) => ({
        cursor: cursorOf(offset + index),
        node: await issueObject(ctx, repo, issue, storeRepo),
      })),
    ),
    totalCount: items.length,
    pageInfo: {
      hasNextPage,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}

async function findIssueAsync(
  ctx: GraphQLContext,
  id: string,
): Promise<{ key: string; repo: RepoObject; issue: IssueRecord } | undefined> {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "Issue") return undefined;

  const separator = decoded.rest.lastIndexOf("#");
  if (separator === -1) return undefined;
  const key = decoded.rest.slice(0, separator);
  const number = Number(decoded.rest.slice(separator + 1));
  const [owner, name] = key.split("/");
  if (!owner || !name || !Number.isInteger(number)) return undefined;

  const repo = await repositoryObject(ctx, owner, name);
  if (!repo) return undefined;
  const issue = await ctx.deps.store.repo(key).issues.get(String(number));
  if (!issue) return undefined;
  return { key, repo, issue };
}

async function repositoryFromNode(
  ctx: GraphQLContext,
  id: string,
): Promise<RepoObject | undefined> {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "Repository") return undefined;
  const [owner, name] = decoded.rest.split("/");
  if (!owner || !name) return undefined;
  return repositoryObject(ctx, owner, name);
}

async function mutateIssueRecord(
  repo: RepoStore,
  number: number,
  change: (issue: IssueRecord) => IssueRecord | Promise<IssueRecord>,
): Promise<IssueRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.issues.get(String(number));
    if (!current) return undefined;
    const next = { ...(await change(current)), version: current.version + 1 };
    try {
      return await repo.issues.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`issue ${number} kept changing`);
}

async function labelNamesFromIds(
  ctx: GraphQLContext,
  key: string,
  ids: string[],
): Promise<string[]> {
  const repo = ctx.deps.store.repo(key);
  const names: string[] = [];
  for (const id of ids) {
    const decoded = decodeNode(id);
    if (decoded?.kind !== "Label") continue;
    const name = decoded.rest.split("#").slice(1).join("#");
    if (!name) continue;
    const existing = (await repo.labels.list()).find((label) => label.name === name);
    if (existing) names.push(existing.name);
    else {
      const label: LabelRecord = { id: name, name, color: "ededed", description: "", version: 1 };
      await repo.labels.put(label, 0);
      names.push(name);
    }
  }
  return [...new Set(names)];
}

function loginsFromIds(ids: string[]): string[] {
  const logins: string[] = [];
  for (const id of ids) {
    const decoded = decodeNode(id);
    if (decoded?.kind === "User") logins.push(decoded.rest);
  }
  return [...new Set(logins)];
}

function milestoneFromId(id: string | null | undefined): number | undefined {
  if (!id) return undefined;
  const decoded = decodeNode(id);
  if (decoded?.kind !== "Milestone") return undefined;
  const number = Number(decoded.rest.split("#").pop());
  return Number.isInteger(number) ? number : undefined;
}

interface PullObject {
  __typename: "PullRequest";
  id: string;
  key: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  mergedByLogin?: string;
  mergeCommitOid?: string;
  isDraft: boolean;
  merged: boolean;
  isCrossRepository: boolean;
  /** The owner of the repository the head branch is in. */
  headRepositoryOwnerLogin: string;
  /** The head's repository, when it is not this one; absent means "a branch here". */
  headRepository?: RepoObject;
  maintainerCanModify: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Commits the base lacks, when the head-move measured it; absent means "not counted". */
  commitCount?: number;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  reviewDecision: string | null;
  authorLogin: string;
  baseRefName: string;
  headRefName: string;
  headSha: string;
  baseSha: string;
  headRefOid: string;
  baseRefOid: string;
  repository: RepoObject;
  resourcePath: string;
}

async function pullObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  pull: PullRecord,
): Promise<PullObject> {
  const headKey = pull.headRepo ?? repo.key;
  const headMeta = pull.headRepo ? await ctx.deps.store.repositories.get(pull.headRepo) : undefined;

  // `pullObject` is synchronous and runs for every row of a list, so it cannot diff: the
  // numbers come from the record, and only when they were measured for these exact tips. A
  // push or a retarget changes a sha and the size reads as zero until the next single read
  // fills it in — which is the REST route's job, not a list's.
  const stats =
    pull.stats && pull.stats.headSha === pull.headSha && pull.stats.baseSha === pull.baseSha
      ? pull.stats
      : undefined;

  return {
    __typename: "PullRequest",
    id: nodeId("PullRequest", `${repo.key}#${pull.number}`),
    key: repo.key,
    number: pull.number,
    title: pull.title,
    body: pull.body,
    url: `${ctx.deps.publicUrl}/${repo.key}/pull/${pull.number}`,
    state: pull.state === "merged" ? "MERGED" : pull.state === "closed" ? "CLOSED" : "OPEN",
    createdAt: iso(pull.createdAt),
    updatedAt: iso(pull.updatedAt),
    closedAt: pull.closedAt ? iso(pull.closedAt) : null,
    mergedAt: pull.mergedAt ? iso(pull.mergedAt) : null,
    ...(pull.mergedBy ? { mergedByLogin: pull.mergedBy.login } : {}),
    ...(pull.mergeCommit ? { mergeCommitOid: pull.mergeCommit } : {}),
    isDraft: pull.draft,
    merged: pull.state === "merged",
    isCrossRepository: headKey !== repo.key,
    headRepositoryOwnerLogin: ownerOf(headKey),
    // Built from the record rather than fetched: `pullObject` is synchronous and is called for
    // every row of a list. `lastPush` is the pull's own update, which is the last moment the
    // head repository is known to have been pushed.
    ...(headMeta
      ? {
          headRepository: await repoObject(ctx, headMeta, {
            defaultBranch: headMeta.defaultBranch,
            lastPush: Math.floor(pull.updatedAt),
          }),
        }
      : {}),
    maintainerCanModify: false,
    additions: stats?.additions ?? 0,
    deletions: stats?.deletions ?? 0,
    changedFiles: stats?.changedFiles ?? 0,
    ...(stats?.commits !== undefined ? { commitCount: stats.commits } : {}),
    // Per-row defaults only. `mergeable` needs the substrate, and `mergeStateStatus` needs the
    // gate, so a list row answers the one thing the record knows: a draft is a draft. The
    // single-pull resolver (`mergeState`) replaces both with the real answer.
    mergeable: "UNKNOWN",
    mergeStateStatus: pull.state === "open" && pull.draft ? "DRAFT" : "UNKNOWN",
    reviewDecision: null,
    authorLogin: pull.author.login,
    baseRefName: pull.baseRef,
    headRefName: pull.headRef,
    headSha: pull.headSha,
    baseSha: pull.baseSha,
    headRefOid: pull.headSha,
    baseRefOid: pull.baseSha,
    repository: repo,
    resourcePath: `/${repo.key}/pull/${pull.number}`,
  };
}

async function branchShaFor(
  ctx: GraphQLContext,
  key: string,
  branch: string,
): Promise<string | undefined> {
  const { refs } = await ctx.deps.enroute.listRefs(key, [`refs/heads/${branch}`]);
  return refs.find((ref) => ref.name === `refs/heads/${branch}`)?.objectId;
}

const UNKNOWN_MERGE_STATE = { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" } as const;

/**
 * `mergeable` and `mergeStateStatus` for one pull, in GitHub's vocabulary.
 *
 * This belongs to a single-pull read and never to a list row: the answer costs `ListRefs`,
 * `IsAncestor` and the merge gate's own store reads, while `pullObject` runs once per row of
 * `pullRequests(first: 50)` and once per search hit. A list says only what the record already
 * knows (`mergeStateStatus: DRAFT`), and `gh pr view` gets the real answer.
 *
 * The gate itself is reused, not re-derived (D41): a second implementation of "may this
 * merge" is exactly the drift the single-gate decision exists to prevent.
 *
 * `CONFLICTING` and `DIRTY` are never answered, and that is deliberate. Enroute exposes a
 * two-tree diff, which "reports what is between two commits and holds no opinion about how
 * they are related"; it offers no merge-tree judgement, and D21's merge replays the head's
 * tree instead of running a three-way merge. Telling a conflicted pull from a clean one would
 * take object reads and a merge algorithm in Korrekt. A guess dressed as a fact is worse than
 * `UNKNOWN`, so neither value is produced.
 */
async function mergeState(
  ctx: GraphQLContext,
  repo: RepoObject,
  pull: PullRecord,
): Promise<{
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  reviewDecision: string | null;
}> {
  // A closed or merged pull has no merge state, and says so rather than guessing one.
  if (pull.state !== "open") return { ...UNKNOWN_MERGE_STATE, reviewDecision: null };

  let status: MergeabilityStatus;
  try {
    status = await mergeability(ctx.deps, repo.key, ctx.deps.store.repo(repo.key), pull);
  } catch {
    // "I cannot check" is `UNKNOWN`, not a state the read never saw.
    return { ...UNKNOWN_MERGE_STATE, reviewDecision: null };
  }

  // The gate answers "behind" before it answers anything about policy, so an up-to-date head
  // is one of these reasons only. For those the merge is the squash replay of the head's tree
  // (D21): it cannot conflict, which is what makes `MERGEABLE` a fact here rather than a hope.
  const upToDate =
    status.reason === "clean" ||
    status.reason === "hold" ||
    status.reason === "approvals" ||
    status.reason === "checks-failing" ||
    status.reason === "checks-pending";
  const mergeable = upToDate ? ("MERGEABLE" as const) : ("UNKNOWN" as const);
  const reviewDecision = status.reviewDecision;

  // A draft cannot be merged at all, so no other state decides it.
  if (pull.draft) return { mergeable, mergeStateStatus: "DRAFT", reviewDecision };

  // Whether updating a behind branch would conflict is the update's answer, which happens
  // outside this forge: the state is certain, the eventual mergeability is not.
  if (status.reason === "behind") {
    return { mergeable: "UNKNOWN", mergeStateStatus: "BEHIND", reviewDecision };
  }
  // A head in another repository, or a base branch that is gone: the objects a merge needs
  // are not all here, so neither field has an answer.
  if (!upToDate) return { ...UNKNOWN_MERGE_STATE, reviewDecision };

  return {
    mergeable,
    mergeStateStatus:
      status.reason === "checks-failing"
        ? "UNSTABLE"
        : status.reason === "clean"
          ? "CLEAN"
          : "BLOCKED",
    reviewDecision,
  };
}

async function pullConnection(
  ctx: GraphQLContext,
  repo: RepoObject,
  args: {
    first?: number | null;
    after?: string | null;
    states?: Array<"OPEN" | "CLOSED" | "MERGED"> | null;
    baseRefName?: string | null;
    headRefName?: string | null;
    orderBy?: { field: string; direction: string } | null;
  },
): Promise<Record<string, unknown>> {
  const storeRepo = ctx.deps.store.repo(repo.key);
  const first = Math.min(100, Math.max(1, args.first ?? 30));
  const offset = offsetOf(args.after);
  let items = await storeRepo.pulls.list();

  if (args.states && args.states.length > 0) {
    const states = new Set(args.states);
    items = items.filter((pull) =>
      states.has(pull.state === "merged" ? "MERGED" : pull.state === "closed" ? "CLOSED" : "OPEN"),
    );
  }
  if (args.baseRefName) items = items.filter((pull) => pull.baseRef === args.baseRefName);
  if (args.headRefName) {
    // `owner:branch` is the form `gh pr list --head` takes for a head elsewhere, and the branch
    // is the part the record stores; the owner is a property of `headRepository`, not of the name.
    const wanted = args.headRefName.includes(":")
      ? args.headRefName.slice(args.headRefName.indexOf(":") + 1)
      : args.headRefName;
    items = items.filter((pull) => pull.headRef === wanted);
  }

  const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
  items.sort((left, right) =>
    left.createdAt === right.createdAt
      ? 0
      : left.createdAt > right.createdAt
        ? direction
        : -direction,
  );

  const page = items.slice(offset, offset + first);
  return {
    nodes: await Promise.all(page.map((pull) => pullObject(ctx, repo, pull))),
    edges: await Promise.all(
      page.map(async (pull, index) => ({
        cursor: cursorOf(offset + index),
        node: await pullObject(ctx, repo, pull),
      })),
    ),
    totalCount: items.length,
    pageInfo: {
      hasNextPage: offset + first < items.length,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}

async function findPullAsync(
  ctx: GraphQLContext,
  id: string,
): Promise<{ key: string; repo: RepoObject; pull: PullRecord } | undefined> {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "PullRequest") return undefined;
  const separator = decoded.rest.lastIndexOf("#");
  if (separator === -1) return undefined;
  const key = decoded.rest.slice(0, separator);
  const number = Number(decoded.rest.slice(separator + 1));
  const [owner, name] = key.split("/");
  if (!owner || !name || !Number.isInteger(number)) return undefined;

  const repo = await repositoryObject(ctx, owner, name);
  if (!repo) return undefined;
  const pull = await ctx.deps.store.repo(key).pulls.get(String(number));
  if (!pull) return undefined;
  return { key, repo, pull };
}

async function mutatePullRecord(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord | Promise<PullRecord>,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.pulls.get(String(number));
    if (!current) return undefined;
    const next = { ...(await change(current)), version: current.version + 1 };
    try {
      return await repo.pulls.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`pull ${number} kept changing`);
}

function field(schema: GraphQLSchema, type: string, name: string): GraphQLField<unknown, unknown> {
  const object = schema.getType(type) as GraphQLObjectType | GraphQLInterfaceType | undefined;
  const fields = object?.getFields();
  const selected = fields?.[name];
  if (!selected) throw new Error(`schema has no ${type}.${name}`);
  return selected as GraphQLField<unknown, unknown>;
}

interface GitActorObject {
  __typename: "GitActor";
  name: string | null;
  email: string | null;
  date: string;
  /** What `GitActor.user` resolves, in the same way REST's `author` is derived. */
  login: string | null;
}

/** A `Commit` whose every non-nullable field is already read: nothing here is a placeholder. */
interface CommitObject {
  __typename: "Commit";
  id: string;
  key: string;
  oid: string;
  abbreviatedOid: string;
  commitUrl: string;
  repository: RepoObject;
  message: string;
  messageHeadline: string;
  messageBody: string | null;
  authoredDate: string;
  committedDate: string;
  author: GitActorObject;
  committer: GitActorObject;
  treeOid: string;
  parentIds: string[];
}

interface TreeObject {
  __typename: "Tree";
  oid: string;
  abbreviatedOid: string;
  commitUrl: string;
  repository: RepoObject;
  treeId: string;
}

function loginFromEmail(email: string): string | null {
  const local = email.split("@")[0];
  return local ? local : null;
}

function gitActor(identity: { name: string; email: string; timestamp?: number }): GitActorObject {
  return {
    __typename: "GitActor",
    name: identity.name || null,
    email: identity.email || null,
    // Git records both dates with every commit; the epoch is only reachable for a hand-built
    // object, and `iso` is what REST prints for the same missing timestamp.
    date: iso(identity.timestamp),
    login: loginFromEmail(identity.email),
  };
}

function commitUrlFor(repo: RepoObject, oid: string): string {
  return `${repo.url}/commit/${oid}`;
}

function commitObject(repo: RepoObject, commit: EnrouteCommit): CommitObject {
  return {
    __typename: "Commit",
    id: nodeId("Commit", commit.id),
    // Read by `Commit.statusCheckRollup`, which needs the repository's checks by key.
    key: repo.key,
    oid: commit.id,
    abbreviatedOid: commit.id.slice(0, 7),
    commitUrl: commitUrlFor(repo, commit.id),
    repository: repo,
    message: commitMessage(commit),
    messageHeadline: commit.summary,
    messageBody: commit.body ? commit.body : null,
    authoredDate: iso(commit.author.timestamp),
    committedDate: iso(commit.committer.timestamp),
    author: gitActor(commit.author),
    committer: gitActor(commit.committer),
    treeOid: commit.treeId,
    parentIds: commit.parentIds,
  };
}

/**
 * One commit by id, or nothing.
 *
 * `Commit.message` is `String!`, so a `Commit` may only exist once its message has been read;
 * every caller that cannot read one answers null (or omits the node) rather than sending an
 * object that would fail the whole query on a non-nullable field.
 */
async function readCommitObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  sha: string,
): Promise<CommitObject | undefined> {
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(sha)) return undefined;
  try {
    const commit = await readCommit(ctx.deps, repo.key, sha);
    return commit ? commitObject(repo, commit) : undefined;
  } catch {
    return undefined;
  }
}

/** How far a pull's commit walk reads: the same three pages of a hundred as REST. */
const PULL_COMMIT_PAGE = 100;
const PULL_COMMIT_PAGES = 3;

/**
 * Whether the connection's selection actually asks for rows.
 *
 * `gh` asks for `commits { totalCount }` in some queries and `commits(first: 1) { nodes }`
 * in others. When the record already carries the count, the first kind must not pay for a
 * walk; this is what tells the resolver which kind it is answering.
 */
function connectionWantsNodes(info: GraphQLResolveInfo | undefined): boolean {
  if (!info) return true;
  return info.fieldNodes.some((node) =>
    (node.selectionSet?.selections ?? []).some(
      (selection) =>
        selection.kind === "Field" &&
        (selection.name.value === "nodes" || selection.name.value === "edges"),
    ),
  );
}

/**
 * The commits a pull's head has that its base lacks, head first.
 *
 * `stopAfter` bounds what is read, never the total: when the record already knows the
 * count the walk may end at the newest page the caller asked for. Without a stored count
 * the caller must let it reach the base, because then the walk *is* the count.
 */
async function walkPullCommits(
  ctx: GraphQLContext,
  pull: PullObject,
  stopAfter?: number,
): Promise<EnrouteCommit[]> {
  const bases = await ctx.deps.enroute.findMergeBases(
    pull.repository.key,
    pull.headSha,
    pull.baseSha,
  );
  const base = bases.baseCommitIds[0] ?? pull.baseSha;
  const walked: EnrouteCommit[] = [];
  let token = "";
  for (let page = 0; page < PULL_COMMIT_PAGES; page++) {
    const result = await ctx.deps.enroute.listCommits(pull.repository.key, pull.headSha, {
      limit: PULL_COMMIT_PAGE,
      pageToken: token,
    });
    for (const commit of result.commits) {
      if (commit.id === base) return walked;
      walked.push(commit);
      if (stopAfter !== undefined && walked.length >= stopAfter) return walked;
    }
    token = result.nextPageToken;
    if (!token) return walked;
  }
  return walked;
}

function treeObject(repo: RepoObject, treeId: string, commitOid: string): TreeObject {
  return {
    __typename: "Tree",
    oid: treeId,
    abbreviatedOid: treeId.slice(0, 7),
    commitUrl: commitUrlFor(repo, commitOid),
    repository: repo,
    treeId,
  };
}

/**
 * The change kind `DiffCommit` states: it names the old and the new object id per path and
 * nothing else, so a path with no old id is an addition, one with no new id a deletion, and
 * everything else a modification. A rename is therefore a deletion plus an addition, which
 * is what the diff says; `RENAMED` and `COPIED` are never produced rather than guessed.
 */
function changeTypeOf(change: FileChange): "ADDED" | "MODIFIED" | "DELETED" {
  if (!change.oldObjectId) return "ADDED";
  if (!change.newObjectId) return "DELETED";
  return "MODIFIED";
}

/**
 * `Repository.object(expression)`, in the vocabulary GitHub's revision expressions use.
 *
 * The substrate exposes refs, commits and trees, and no `rev-parse`: a branch or tag name, a
 * full object id, `HEAD` and the `^{tree}` peel are answerable, and an abbreviated object id
 * is not (Enroute rejects one), so it answers null instead of a scan of every ref.
 */
async function resolveExpression(
  ctx: GraphQLContext,
  repo: RepoObject,
  expression: string,
): Promise<CommitObject | TreeObject | undefined> {
  let wanted = expression.trim();
  if (wanted === "") return undefined;

  let peelTree = false;
  if (wanted.endsWith("^{tree}")) {
    wanted = wanted.slice(0, -"^{tree}".length);
    peelTree = true;
  } else if (wanted.endsWith("^{commit}")) {
    wanted = wanted.slice(0, -"^{commit}".length);
  } else if (wanted.includes("^") || wanted.includes("~")) {
    // `main~2` and `main^` name a commit the substrate has no call for. Ancestry is
    // answered by `ListCommits`, but only from a tip, and walking it would invent a
    // resolution the client did not ask this forge to perform.
    return undefined;
  }

  if (wanted === "HEAD" || wanted === "@") wanted = repo.defaultBranch;
  else if (wanted.startsWith("refs/heads/")) wanted = wanted.slice("refs/heads/".length);
  else if (wanted.startsWith("refs/tags/")) wanted = wanted.slice("refs/tags/".length);

  // The same resolution REST uses for `/commits/:ref` and `/git/trees/:sha`: a branch or
  // tag name, or a full object id. Somebody else's `rev-parse` is not re-implemented here.
  const resolved = await resolveRef(ctx.deps, repo.key, wanted);
  if (!resolved) return undefined;

  const commit = await readCommitObject(ctx, repo, resolved.sha);
  if (!commit) return undefined;
  return peelTree ? treeObject(repo, commit.treeOid, commit.oid) : commit;
}

/**
 * The rollup `gh pr checks` reads (D38). Both shapes appear as themselves, because the
 * union is what the CLI distinguishes and a fabricated single kind would hide a failure.
 */
async function rollupFor(
  ctx: GraphQLContext,
  key: string,
  sha: string,
): Promise<{ contexts: Record<string, unknown> }> {
  const repo = ctx.deps.store.repo(key);
  const defaultBranch = await defaultBranchOf(ctx, key);
  const rule = (await repo.protections.list()).find(
    (candidate) => candidate.pattern === `refs/heads/${defaultBranch}`,
  );
  const required = new Set(rule?.requiredStatusChecks ?? []);

  // One context per check name, the latest run of it: a re-run writes a second record for
  // the same name, and the rollup's job is the current result of that check. Listing both
  // printed the same check twice and made the summary depend on the order records arrived.
  const runs = (await repo.checkRuns.list()).filter((run) => run.headSha === sha);
  const latest = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    const seen = latest.get(run.name);
    if (!seen || (run.startedAt ?? 0) >= (seen.startedAt ?? 0)) latest.set(run.name, run);
  }

  const nodes: Array<Record<string, unknown>> = [...latest.values()].map((run) => ({
    __typename: "CheckRun",
    name: run.name,
    status:
      run.status === "completed"
        ? "COMPLETED"
        : run.status === "in_progress"
          ? "IN_PROGRESS"
          : "QUEUED",
    conclusion: run.conclusion ? run.conclusion.toUpperCase() : null,
    startedAt: run.startedAt ? iso(run.startedAt) : null,
    completedAt: run.completedAt ? iso(run.completedAt) : null,
    detailsUrl: run.detailsUrl ?? null,
    // A suite exists for these runs (its id is derived from the commit), but it is not a
    // GitHub Actions workflow run, and naming one would be a workflow that never ran.
    checkSuite: { __typename: "CheckSuite", workflowRun: null },
    required: required.has(run.name),
  }));

  for (const status of (await repo.statuses.list()).filter((entry) => entry.sha === sha)) {
    nodes.push({
      __typename: "StatusContext",
      context: status.context,
      state: status.state.toUpperCase(),
      targetUrl: status.targetUrl ?? null,
      createdAt: iso(status.createdAt),
      description: status.description ?? null,
      required: required.has(status.context),
    });
  }

  return {
    contexts: {
      nodes,
      totalCount: nodes.length,
      pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
    },
  };
}

async function defaultBranchOf(ctx: GraphQLContext, key: string): Promise<string> {
  return (await ctx.deps.store.repositories.get(key))?.defaultBranch ?? "main";
}

/** `@login` references in a body or comment, for `mentions:`. Mirrors `src/api/v3/search.ts`. */
function mentionedLogins(text: string): string[] {
  const logins = new Set<string>();
  for (const match of text.matchAll(/@([a-z0-9][a-z0-9-]*)/gi)) {
    if (match[1]) logins.add(match[1]);
  }
  return [...logins];
}

/** Whether a repository key passes the `repo:` pre-filter, so the scan stays small. */
function searchRepoAllowed(query: SearchQuery, key: string): boolean {
  const { positive, negative } = queryValues(query, "repo");
  const lower = key.toLowerCase();
  if (negative.some((value) => value.toLowerCase() === lower)) return false;
  return positive.length === 0 || positive.some((value) => value.toLowerCase() === lower);
}

/**
 * The comment text and the logins it names, per record. This is the same block REST search
 * runs, kept in step deliberately: `mentions:@me` has to answer the same record in both
 * halves, and `gh status` reads this one while `gh search prs` reads the other.
 */
async function discussionOf(bucket: RepoStore, viewer: string) {
  const comments = await bucket.comments.list();
  const reviewComments = new Map<number, Array<{ body: string; login: string }>>();
  for (const comment of await bucket.reviewComments.list()) {
    const bodies = reviewComments.get(comment.pullNumber) ?? [];
    bodies.push({ body: comment.body, login: comment.author.login });
    reviewComments.set(comment.pullNumber, bodies);
  }

  // A mention only counts when somebody else wrote it: your own words do not put the
  // subject on your status page.
  return (subjectType: "issue" | "pull", number: number) => {
    const texts: string[] = [];
    const mentions: string[] = [];
    const record = (body: string, author: string) => {
      texts.push(body);
      if (author.toLowerCase() === viewer.toLowerCase()) return;
      mentions.push(...mentionedLogins(body));
    };
    for (const comment of comments) {
      if (comment.subjectType !== subjectType || comment.subjectNumber !== number) continue;
      record(comment.body, comment.author.login);
    }
    // Review comments are comments on the pull request too, and `mentions:` has to find
    // a person named in one or `gh status` stays blind to review threads.
    if (subjectType === "pull") {
      for (const comment of reviewComments.get(number) ?? []) record(comment.body, comment.login);
    }
    return { texts, mentions };
  };
}

/** Who reviewed each pull, for `reviewed-by:`. */
async function reviewerLogins(bucket: RepoStore): Promise<Map<number, string[]>> {
  const reviewedBy = new Map<number, string[]>();
  for (const review of await bucket.reviews.list()) {
    const logins = reviewedBy.get(review.pullNumber) ?? [];
    logins.push(review.author.login);
    reviewedBy.set(review.pullNumber, logins);
  }
  return reviewedBy;
}

/** The repository a search would show, or undefined when it is gone or unreadable. */
async function searchableRepository(
  ctx: GraphQLContext,
  key: string,
): Promise<RepoObject | undefined> {
  let repo;
  try {
    repo = await ctx.deps.enroute.getRepository(key);
  } catch {
    return undefined;
  }
  const meta = await metaFor(ctx.deps, key, repo, ctx.claims);
  if (!canRead(await contextAccess(ctx), key, meta)) return undefined;
  return repoObject(ctx, meta, repo);
}

/**
 * `first`/`after` over one already-ordered list, in the shape `SearchResultItemConnection`
 * advertises. `gh` does not paginate a search, but a cursor that round-trips costs nothing.
 */
function searchConnection(
  nodes: Array<Record<string, unknown>>,
  first: number,
  offset: number,
): Record<string, unknown> {
  const page = nodes.slice(offset, offset + first);
  return {
    // Every match, not the page: that is what GitHub counts and what `gh search` prints.
    issueCount: nodes.length,
    nodes: page,
    edges: page.map((node, index) => ({ cursor: cursorOf(offset + index), node })),
    pageInfo: {
      hasNextPage: nodes.length > offset + first,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length - 1) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}

/**
 * Repository languages and licence: read from the default branch's tree, never guessed.
 *
 * GitHub ranks languages by bytes. Enroute's `ListTree` carries no sizes on purpose — a
 * size would cost a read of every blob — so `LanguageEdge.size` here counts *files*, and
 * the percentages `gh repo view` derives from it are a file-extension heuristic. That is
 * stated in `docs/user/gh-cli.md` rather than implied.
 *
 * The scan is bounded and honest about being bounded: a tree that cannot be read, or one
 * the listing truncated, answers `null`/empty instead of a percentage list computed over
 * part of a repository.
 */

interface LanguageInfo {
  name: string;
  color: string | null;
}

/** GitHub's own colours, so the bar in the UI and `Language.color` agree. */
const LANGUAGES_BY_EXTENSION: Record<string, LanguageInfo> = {
  ts: { name: "TypeScript", color: "#3178c6" },
  tsx: { name: "TypeScript", color: "#3178c6" },
  js: { name: "JavaScript", color: "#f1e05a" },
  jsx: { name: "JavaScript", color: "#f1e05a" },
  mjs: { name: "JavaScript", color: "#f1e05a" },
  cjs: { name: "JavaScript", color: "#f1e05a" },
  py: { name: "Python", color: "#3572A5" },
  go: { name: "Go", color: "#00ADD8" },
  rs: { name: "Rust", color: "#dea584" },
  java: { name: "Java", color: "#b07219" },
  kt: { name: "Kotlin", color: "#A97BFF" },
  kts: { name: "Kotlin", color: "#A97BFF" },
  rb: { name: "Ruby", color: "#701516" },
  php: { name: "PHP", color: "#4F5D95" },
  c: { name: "C", color: "#555555" },
  h: { name: "C", color: "#555555" },
  cc: { name: "C++", color: "#f34b7d" },
  cpp: { name: "C++", color: "#f34b7d" },
  cxx: { name: "C++", color: "#f34b7d" },
  hpp: { name: "C++", color: "#f34b7d" },
  cs: { name: "C#", color: "#178600" },
  swift: { name: "Swift", color: "#F05138" },
  scala: { name: "Scala", color: "#c22d40" },
  sh: { name: "Shell", color: "#89e051" },
  bash: { name: "Shell", color: "#89e051" },
  zsh: { name: "Shell", color: "#89e051" },
  sql: { name: "SQL", color: null },
  lua: { name: "Lua", color: "#000080" },
  pl: { name: "Perl", color: "#0298c3" },
  pm: { name: "Perl", color: "#0298c3" },
  r: { name: "R", color: "#198CE7" },
  ex: { name: "Elixir", color: "#6e4a7e" },
  exs: { name: "Elixir", color: "#6e4a7e" },
  erl: { name: "Erlang", color: "#B83998" },
  hs: { name: "Haskell", color: "#5e5086" },
  zig: { name: "Zig", color: "#ec915c" },
  dart: { name: "Dart", color: "#00B4AB" },
  vue: { name: "Vue", color: "#41b883" },
  svelte: { name: "Svelte", color: "#ff3e00" },
  html: { name: "HTML", color: "#e34c26" },
  htm: { name: "HTML", color: "#e34c26" },
  css: { name: "CSS", color: "#563d7c" },
  scss: { name: "SCSS", color: "#c6538c" },
  md: { name: "Markdown", color: "#083fa1" },
  markdown: { name: "Markdown", color: "#083fa1" },
  json: { name: "JSON", color: null },
};

/**
 * A heuristic, and only a heuristic: the extension is the whole signal. Files with no
 * known extension — `Makefile`, `.gitignore`, an image — contribute nothing, so a
 * repository of those reports no languages rather than a plausible-looking guess.
 */
function languageOfPath(path: string): LanguageInfo | undefined {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  // A dotfile (`.gitignore`) has no extension, and neither has `Makefile`.
  if (dot <= 0) return undefined;
  return LANGUAGES_BY_EXTENSION[base.slice(dot + 1).toLowerCase()];
}

/**
 * One tree read per request per repository. `gh repo view --json
 * latestRelease,languages,licenseInfo,primaryLanguage` sends a single query, so without
 * this the languages, the primary language and the licence would walk the tree three times.
 * The cache is keyed on the context object, which the route builds per request, so nothing
 * outlives the request that read it.
 */
const treeByRequest = new WeakMap<
  GraphQLContext,
  Map<string, Promise<Map<string, string> | undefined>>
>();

function defaultBranchTree(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<Map<string, string> | undefined> {
  let perRequest = treeByRequest.get(ctx);
  if (!perRequest) {
    perRequest = new Map();
    treeByRequest.set(ctx, perRequest);
  }

  const cached = perRequest.get(repo.key);
  if (cached) return cached;

  const pending = readDefaultBranchTree(ctx, repo).catch(() => undefined);
  perRequest.set(repo.key, pending);
  return pending;
}

async function readDefaultBranchTree(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<Map<string, string> | undefined> {
  const refName = repo.defaultBranch.startsWith("refs/")
    ? repo.defaultBranch
    : `refs/heads/${repo.defaultBranch}`;
  const refs = await ctx.deps.enroute.listRefs(repo.key);
  const head = refs.refs.find((ref) => ref.name === refName)?.objectId;
  if (!head) return undefined;
  return listTreeBlobs(ctx.deps.enroute, repo.key, head);
}

interface LanguageTotal extends LanguageInfo {
  files: number;
}

async function repositoryLanguages(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<LanguageTotal[]> {
  const tree = await defaultBranchTree(ctx, repo);
  if (!tree) return [];

  const totals = new Map<string, LanguageTotal>();
  for (const path of tree.keys()) {
    const language = languageOfPath(path);
    if (!language) continue;
    const total = totals.get(language.name) ?? { ...language, files: 0 };
    total.files += 1;
    totals.set(language.name, total);
  }

  // Largest first, so `primaryLanguage` is the head of the list gh is already reading.
  // Ties break on name, because equal counts would otherwise inherit listing order.
  return [...totals.values()].sort(
    (left, right) => right.files - left.files || left.name.localeCompare(right.name),
  );
}

interface LicenseFacts {
  key: string;
  name: string;
  nickname: string;
  spdxId: string;
}

/**
 * Recognised by what the file says, not by what it is called. Each test is a pair of
 * phrases the licence itself carries and its look-alikes do not: Apache 1.1 lacks
 * `version 2.0`, BSD-2-Clause lacks the third clause, LGPL and AGPL lack the bare
 * `GNU GENERAL PUBLIC LICENSE` title, and MIT-0 lacks the attribution sentence. A file
 * that matches none of them is a licence this forge cannot name, and `null` says so — a
 * guess is worse than an admission, because `gh repo view` prints it as fact.
 */
const LICENSE_SIGNATURES: Array<LicenseFacts & { matches: (text: string) => boolean }> = [
  {
    spdxId: "Apache-2.0",
    key: "apache-2.0",
    name: "Apache License 2.0",
    nickname: "Apache 2.0",
    matches: (text) => text.includes("apache license") && text.includes("version 2.0"),
  },
  {
    spdxId: "GPL-3.0",
    key: "gpl-3.0",
    name: "GNU General Public License v3.0",
    nickname: "GNU GPLv3",
    matches: (text) => text.includes("gnu general public license") && text.includes("version 3"),
  },
  {
    spdxId: "ISC",
    key: "isc",
    name: "ISC License",
    nickname: "ISC",
    matches: (text) =>
      text.includes("permission to use, copy, modify, and/or distribute this software"),
  },
  {
    spdxId: "BSD-3-Clause",
    key: "bsd-3-clause",
    name: 'BSD 3-Clause "New" or "Revised" License',
    nickname: "BSD 3-Clause",
    matches: (text) =>
      text.includes("redistribution and use in source and binary forms") &&
      text.includes("neither the name of"),
  },
  {
    spdxId: "MIT",
    key: "mit",
    name: "MIT License",
    nickname: "MIT",
    matches: (text) =>
      text.includes("permission is hereby granted, free of charge") &&
      text.includes("the above copyright notice and this permission notice shall be included"),
  },
];

/** `LICENSE`, `LICENSE.md`, `COPYING`, `LICENCE-MIT`, `UNLICENSE`, … */
const LICENSE_FILE = /^(licen[cs]e|copying|unlicense)([-._][a-z0-9._-]+)?$/i;

/** Enough for every licence above in full; the match only reads the head anyway. */
const LICENSE_READ_BYTES = 64 * 1024;
const LICENSE_HEAD_CHARS = 4000;

/** Lower rank wins. A bare `LICENSE` is the repository's licence before `LICENSE-MIT` is. */
function licensePreference(path: string): number {
  const upper = path.toUpperCase();
  if (upper === "LICENSE" || upper === "LICENCE") return 0;
  if (upper === "COPYING") return 1;
  if (/^LICEN[CS]E\.(MD|TXT|RST)$/.test(upper)) return 2;
  return 3;
}

async function repositoryLicense(
  ctx: GraphQLContext,
  repo: RepoObject,
): Promise<LicenseFacts | null> {
  const tree = await defaultBranchTree(ctx, repo);
  if (!tree) return null;

  // Root only: a licence file in a subdirectory licenses that directory, not the
  // repository, and reporting it would misstate the whole repository's terms.
  const candidate = [...tree.keys()]
    .filter((path) => !path.includes("/") && LICENSE_FILE.test(path))
    .sort(
      (left, right) =>
        licensePreference(left) - licensePreference(right) || left.localeCompare(right),
    )[0];
  if (!candidate) return null;

  const objectId = tree.get(candidate);
  if (!objectId) return null;

  let text: string;
  try {
    const object = await ctx.deps.enroute.getObject(repo.key, objectId, {
      maxBytes: LICENSE_READ_BYTES,
    });
    if (object.header.kind !== "blob") return null;
    text = new TextDecoder().decode(object.data.subarray(0, LICENSE_HEAD_CHARS)).toLowerCase();
  } catch {
    // Unreadable is not "unlicensed": both answer null, which is the only honest answer
    // when the text never arrived.
    return null;
  }

  // Line wrapping differs between copies of the same licence; collapsing whitespace lets
  // one phrase match the text however it was wrapped.
  const normalised = text.replace(/\s+/g, " ");

  for (const signature of LICENSE_SIGNATURES) {
    if (!signature.matches(normalised)) continue;
    const { matches: _matches, ...facts } = signature;
    return facts;
  }

  return null;
}

export function createGraphQLSchema(): GraphQLSchema {
  const schema = buildSchema(SDL);

  for (const scalarName of ["DateTime", "URI", "HTML", "GitSSHRemote", "GitObjectID"]) {
    const scalar = schema.getType(scalarName) as GraphQLScalarType;
    scalar.serialize = (value) => String(value);
    scalar.parseValue = (value) => value;
    scalar.parseLiteral = (node) => ("value" in node ? node.value : null);
  }

  const ownerInterface = schema.getType("RepositoryOwner") as GraphQLInterfaceType;
  ownerInterface.resolveType = (value) => (value as OwnerObject).__typename;

  const nodeInterface = schema.getType("Node") as GraphQLInterfaceType;
  nodeInterface.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  const issueOrPull = schema.getType("IssueOrPullRequest") as GraphQLUnionType;
  issueOrPull.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  const requestedReviewer = schema.getType("RequestedReviewer") as GraphQLUnionType;
  requestedReviewer.resolveType = (value) =>
    (value as { __typename?: string }).__typename ?? undefined;

  const lockable = schema.getType("Lockable") as GraphQLInterfaceType;
  lockable.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  // `Repository.object` and `Ref.target` are the two places a caller asks for "some Git
  // object" and then a fragment; without this the interface cannot pick Commit or Tree.
  const gitObject = schema.getType("GitObject") as GraphQLInterfaceType;
  gitObject.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  const checkContext = schema.getType("StatusCheckRollupContext") as GraphQLUnionType;
  checkContext.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  field(schema, "Query", "viewer").resolve = (_source, _args, context) => {
    const ctx = context as GraphQLContext;
    return ownerObject(ctx, ctx.claims.login);
  };

  field(schema, "Query", "repositoryOwner").resolve = async (
    _source,
    args: { login: string },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    return ownerObject(ctx, args.login);
  };

  field(schema, "Query", "repository").resolve = async (
    _source,
    args: { owner: string; name: string },
    context,
  ) => {
    return repositoryObject(context as GraphQLContext, args.owner, args.name);
  };

  /**
   * D27: one grammar. `gh status` sends `assignee:@me state:open archived:false`, so the
   * same parser REST uses decides what matches and `compareSubjects` decides the order.
   * The hand-rolled matcher that stood here recognised `review-requested:` and then
   * returned an empty page, and folded `mentions:` into nothing — which is why the same
   * query answered over REST and not over GraphQL.
   */
  field(schema, "Query", "search").resolve = async (
    _source,
    args: {
      query: string;
      type: "ISSUE" | "REPOSITORY" | "USER";
      first?: number;
      after?: string;
    },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const query = parseSearchQuery(args.query);
    const viewer = ctx.claims.login;
    const first = Math.max(1, Math.min(100, args.first ?? 10));
    const offset = offsetOf(args.after);

    if (args.type === "REPOSITORY") {
      // Repository search narrows with the same matcher REST uses, so `topic:`, `org:`,
      // `archived:` and a bare term mean one thing on both halves. `gh search repos`
      // sends `topic:` and `repo:`, and `gh repo list` sends nothing but its own paging.
      const repositories: Array<Record<string, unknown>> = [];
      for (const key of ctx.deps.registry.keys()) {
        if (!searchRepoAllowed(query, key)) continue;
        const repo = await searchableRepository(ctx, key);
        if (!repo) continue;
        const meta = await ctx.deps.store.repositories.get(key);
        const subject: SearchSubject = {
          kind: "repository",
          repo: key,
          title: key,
          body: meta?.description ?? "",
          topics: meta?.topics ?? [],
          archived: meta?.archived,
          createdAt: meta?.createdAt,
          updatedAt: meta?.updatedAt,
        };
        if (!matchesSearchQuery(query, subject, { viewer: ctx.claims.login })) continue;
        repositories.push(repo as never);
      }
      return searchConnection(repositories, first, offset);
    }

    if (args.type !== "ISSUE") return searchConnection([], first, offset);

    const matched: Array<{ node: Record<string, unknown>; subject: SearchSubject }> = [];

    for (const key of ctx.deps.registry.keys()) {
      if (!searchRepoAllowed(query, key)) continue;
      const repoValue = await searchableRepository(ctx, key);
      if (!repoValue) continue;

      const bucket = ctx.deps.store.repo(key);
      const threadOf = await discussionOf(bucket, viewer);
      const reviewedBy = await reviewerLogins(bucket);
      const milestones = new Map(
        (await bucket.milestones.list()).map((item) => [item.number, item.title]),
      );

      // An "issue" search returns both kinds unless `is:` narrows it, exactly as REST does.
      for (const issue of await bucket.issues.list()) {
        const thread = threadOf("issue", issue.number);
        const bodyMentions =
          issue.author.login.toLowerCase() === viewer.toLowerCase()
            ? []
            : mentionedLogins(issue.body);
        const subject: SearchSubject = {
          kind: "issue",
          repo: key,
          archived: repoValue.isArchived,
          title: issue.title,
          body: issue.body,
          comments: thread.texts,
          state: issue.state,
          author: issue.author.login,
          assignees: issue.assignees,
          labels: issue.labels,
          // An issue without a milestone is answerable ("none"), unlike a pull request,
          // which has no milestone field at all.
          milestone: issue.milestone === undefined ? "" : (milestones.get(issue.milestone) ?? ""),
          milestoneNumber: issue.milestone ?? 0,
          mentions: [...bodyMentions, ...thread.mentions],
          createdAt: issue.createdAt,
          updatedAt: issue.updatedAt,
          commentCount: thread.texts.length,
        };
        if (!matchesSearchQuery(query, subject, { viewer })) continue;
        matched.push({
          node: (await issueObject(ctx, repoValue, issue, bucket)) as never,
          subject,
        });
      }

      for (const pull of await bucket.pulls.list()) {
        const thread = threadOf("pull", pull.number);
        const bodyMentions =
          pull.author.login.toLowerCase() === viewer.toLowerCase()
            ? []
            : mentionedLogins(pull.body);
        const subject: SearchSubject = {
          kind: "pull",
          repo: key,
          archived: repoValue.isArchived,
          title: pull.title,
          body: pull.body,
          comments: thread.texts,
          state: pull.state,
          draft: pull.draft,
          author: pull.author.login,
          // The projection may predate these fields, so the record's own answer wins and
          // an absent list means "nobody", never "search everything".
          labels: pull.labels ?? [],
          assignees: pull.assignees ?? [],
          requestedReviewers: pull.requestedReviewers ?? [],
          reviewedBy: reviewedBy.get(pull.number) ?? [],
          mentions: [...bodyMentions, ...thread.mentions],
          createdAt: pull.createdAt,
          updatedAt: pull.updatedAt,
          commentCount: thread.texts.length,
        };
        if (!matchesSearchQuery(query, subject, { viewer })) continue;
        matched.push({ node: (await pullObject(ctx, repoValue, pull)) as never, subject });
      }
    }

    // One sort, shared with REST: `sort:updated-desc` is the default in both, so the first
    // row of `gh status` and of `/search/issues` is the same record.
    matched.sort((left, right) => compareSubjects(query, left.subject, right.subject));
    return searchConnection(
      matched.map((entry) => entry.node),
      first,
      offset,
    );
  };

  // No fork network (0049), so a repository never has a parent. The field stays because it is
  // part of the schema a client asks for; a wrong answer would be worse than none.
  field(schema, "Repository", "parent").resolve = () => null;

  field(schema, "Repository", "owner").resolve = (source, _args, context) => {
    const repo = source as RepoObject;
    return ownerObject(context as GraphQLContext, repo.ownerLogin);
  };

  field(schema, "Repository", "defaultBranchRef").resolve = async (source, _args, context) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    // Resolved here rather than in `repoObject`: a list of repositories must not pay a
    // `ListRefs` and a commit read per row, and this resolver only runs when the field is
    // selected. An unborn branch keeps the ref it names and answers `target: null`.
    const { refs } = await ctx.deps.enroute.listRefs(repo.key, [
      `refs/heads/${repo.defaultBranch}`,
    ]);
    const tip = refs.find((candidate) => candidate.name === `refs/heads/${repo.defaultBranch}`);
    return {
      id: nodeId("Ref", `${repo.key}:${repo.defaultBranch}`),
      name: repo.defaultBranch,
      prefix: "refs/heads/",
      targetSha: tip?.objectId ?? null,
      repository: repo,
    };
  };

  field(schema, "Repository", "object").resolve = (
    source,
    args: { expression: string },
    context,
  ) => {
    const repo = source as RepoObject;
    return resolveExpression(context as GraphQLContext, repo, args.expression);
  };

  field(schema, "Ref", "target").resolve = async (source, _args, context) => {
    const ref = source as { targetSha?: string | null; repository?: RepoObject };
    if (!ref.targetSha || !ref.repository) return null;
    // A head in another repository names a commit this repository cannot read, and that
    // answers null: the ref is real, the object behind it is not here.
    return (
      (await readCommitObject(context as GraphQLContext, ref.repository, ref.targetSha)) ?? null
    );
  };

  field(schema, "Commit", "tree").resolve = (source) => {
    const commit = source as CommitObject;
    return treeObject(commit.repository, commit.treeOid, commit.oid);
  };

  field(schema, "Commit", "parents").resolve = async (
    source,
    args: { first?: number | null },
    context,
  ) => {
    const commit = source as CommitObject;
    const ctx = context as GraphQLContext;
    const first = Math.min(50, Math.max(1, args.first ?? 10));
    // One read per parent, only when the connection was asked for: the parent ids are
    // already on the commit, but `Commit.message` needs the object itself.
    const nodes = [];
    for (const parentId of commit.parentIds.slice(0, first)) {
      nodes.push((await readCommitObject(ctx, commit.repository, parentId)) ?? null);
    }
    return {
      nodes,
      totalCount: commit.parentIds.length,
      pageInfo: {
        hasNextPage: commit.parentIds.length > first,
        hasPreviousPage: false,
        endCursor: null,
        startCursor: null,
      },
    };
  };

  field(schema, "Commit", "authors").resolve = (source, args: { first?: number | null }) => {
    const commit = source as CommitObject;
    // Only the author is decoded by the substrate; co-author trailers live in the message
    // body and are not counted as authors here, rather than parsed into a guess.
    return { nodes: args.first === 0 ? [] : [commit.author], totalCount: 1 };
  };

  field(schema, "GitActor", "user").resolve = (source, _args, context) => {
    const actor = source as GitActorObject;
    // Mirrors REST's `author`/`committer`: the e-mail's local part names the account. There
    // is no user table to look an address up in (D3), so this is the same inference in both.
    return actor.login ? ownerObject(context as GraphQLContext, actor.login) : null;
  };

  field(schema, "Tree", "entries").resolve = async (source, _args, context) => {
    const tree = source as TreeObject;
    const ctx = context as GraphQLContext;
    try {
      const listing = await ctx.deps.enroute.listTree(tree.repository.key, tree.treeId);
      // `ListTree` names every path under the tree from its root, so one level is the
      // selection of paths with no separator left in them.
      const entries = listing.entries.filter((entry) => !entry.path.includes("/"));
      return entries.map((entry) => ({
        __typename: "TreeEntry",
        name: entry.path,
        path: entry.path,
        type: entry.kind,
        oid: entry.objectId,
        // `mode` and `object` are absent on purpose: `ListTree` carries no mode, and an
        // object per entry would be a read per entry the caller did not ask for.
        mode: null,
        object: null,
      }));
    } catch {
      return null;
    }
  };

  field(schema, "Repository", "repositoryTopics").resolve = async (source, _args, context) => {
    const repo = source as RepoObject;
    const topics =
      (await (context as GraphQLContext).deps.store.repositories.get(repo.key))?.topics ?? [];
    return {
      // `gh --json repositoryTopics` asks for `nodes { topic { name } }`, not a bare name.
      nodes: topics.map((name) => ({
        __typename: "RepositoryTopic",
        topic: { __typename: "Topic", id: nodeId("Topic", name), name },
      })),
      totalCount: topics.length,
    };
  };

  field(schema, "Repository", "primaryLanguage").resolve = async (source, _args, context) => {
    const languages = await repositoryLanguages(context as GraphQLContext, source as RepoObject);
    const primary = languages[0];
    return primary ? { __typename: "Language", name: primary.name, color: primary.color } : null;
  };

  field(schema, "Repository", "languages").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const languages = await repositoryLanguages(context as GraphQLContext, source as RepoObject);
    const first = Math.min(100, Math.max(1, args.first ?? 100));
    const offset = offsetOf(args.after);
    const page = languages.slice(offset, offset + first);

    return {
      edges: page.map((language, index) => ({
        cursor: cursorOf(offset + index),
        // Files, not bytes: see the note on `repositoryLanguages`.
        size: language.files,
        node: { __typename: "Language", name: language.name, color: language.color },
      })),
      nodes: page.map((language) => ({
        __typename: "Language",
        name: language.name,
        color: language.color,
      })),
      totalCount: languages.length,
      totalSize: languages.reduce((sum, language) => sum + language.files, 0),
      pageInfo: {
        hasNextPage: languages.length > offset + first,
        hasPreviousPage: offset > 0,
        endCursor: page.length > 0 ? cursorOf(offset + page.length - 1) : null,
        startCursor: page.length > 0 ? cursorOf(offset) : null,
      },
    };
  };

  field(schema, "Repository", "licenseInfo").resolve = async (source, _args, context) => {
    const license = await repositoryLicense(context as GraphQLContext, source as RepoObject);
    if (!license) return null;
    return { __typename: "License", ...license };
  };

  field(schema, "Repository", "release").resolve = async (
    source,
    args: { tagName: string },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const releases = await ctx.deps.store.repo(repo.key).releases.list();
    const release = releases.find((candidate) => candidate.tagName === args.tagName);
    if (!release) return null;
    const latestTag = releases
      .filter((candidate) => !candidate.draft)
      .sort((left, right) => right.createdAt - left.createdAt)[0]?.tagName;
    return releaseObject(ctx, repo, release, release.tagName === latestTag);
  };

  field(schema, "Repository", "releases").resolve = async (
    source,
    args: {
      first?: number | null;
      after?: string | null;
      orderBy?: { field: string; direction: string } | null;
    },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const releases = [...(await ctx.deps.store.repo(repo.key).releases.list())];
    const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
    const field = args.orderBy?.field ?? "CREATED_AT";
    releases.sort((left, right) =>
      field === "NAME"
        ? direction * left.name.localeCompare(right.name)
        : direction * (left.createdAt - right.createdAt),
    );

    const first = Math.min(100, Math.max(1, args.first ?? 30));
    const offset = offsetOf(args.after);
    // "Latest" is the newest published release, which is what a client shows as current;
    // a draft is not published, so it can never be it.
    const latestTag = releases
      .filter((release) => !release.draft)
      .sort((left, right) => right.createdAt - left.createdAt)[0]?.tagName;
    const nodes = releases
      .slice(offset, offset + first)
      .map((release) => releaseObject(ctx, repo, release, release.tagName === latestTag));
    return {
      nodes,
      totalCount: releases.length,
      pageInfo: {
        hasNextPage: offset + first < releases.length,
        hasPreviousPage: offset > 0,
        endCursor: nodes.length === first ? String(offset + first) : null,
        startCursor: offset > 0 ? String(offset) : null,
      },
    };
  };

  field(schema, "Repository", "latestRelease").resolve = async (source, _args, context) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    // A draft is unpublished; answering with one would put a tag nobody can see at the top
    // of `gh repo view`. Newest first by creation, which is the order the release list uses.
    const latest = (await ctx.deps.store.repo(repo.key).releases.list())
      .filter((release) => !release.draft)
      .sort((left, right) => right.createdAt - left.createdAt)[0];
    if (!latest) return null;
    return releaseObject(ctx, repo, latest, true);
  };

  for (const ownerType of ["User", "Organization"]) {
    const repoField = field(schema, ownerType, "repositories");
    repoField.resolve = async (
      source,
      args: {
        first?: number;
        after?: string;
        privacy?: "PUBLIC" | "PRIVATE";
        orderBy?: { field: string; direction: string };
      },
      context,
    ) => {
      const owner = source as OwnerObject;
      return connection(context as GraphQLContext, owner.login, args);
    };
  }

  field(schema, "Query", "node").resolve = async (_source, args: { id: string }, context) => {
    const ctx = context as GraphQLContext;
    const decoded = decodeNode(args.id);
    if (!decoded) return null;

    if (decoded.kind === "Repository") {
      return repositoryFromNode(ctx, args.id);
    }
    if (decoded.kind === "Issue") {
      const found = await findIssueAsync(ctx, args.id);
      if (!found) return null;
      return issueObject(ctx, found.repo, found.issue, ctx.deps.store.repo(found.key));
    }
    if (decoded.kind === "PullRequest") {
      const found = await findPullAsync(ctx, args.id);
      if (!found) return null;
      const object = await pullObject(ctx, found.repo, found.pull);
      // `node` is a single-pull read like `repository.pullRequest`, so it gets the same answer.
      return { ...object, ...(await mergeState(ctx, found.repo, found.pull)) };
    }
    if (decoded.kind === "User") return ownerObject(ctx, decoded.rest);
    return null;
  };

  field(schema, "Repository", "issues").resolve = (source, args, context) =>
    issueConnection(context as GraphQLContext, source as RepoObject, args);

  field(schema, "Repository", "issue").resolve = async (
    source,
    args: { number: number },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const repo = source as RepoObject;
    const storeRepo = ctx.deps.store.repo(repo.key);
    const issue = await storeRepo.issues.get(String(args.number));
    // GitHub answers an error, not null, for a number that is not an issue. `gh` prints
    // the error; a null made it print an empty record and exit 0.
    if (!issue) throw new Error(`Could not resolve to an Issue with the number of ${args.number}.`);
    return await issueObject(ctx, repo, issue, storeRepo);
  };

  field(schema, "Repository", "issueOrPullRequest").resolve = async (
    source,
    args: { number: number },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const repo = source as RepoObject;
    const storeRepo = ctx.deps.store.repo(repo.key);
    const issue = await storeRepo.issues.get(String(args.number));
    if (issue) return await issueObject(ctx, repo, issue, storeRepo);
    // Pull requests share the number sequence and this union is what `gh issue view`
    // asks, so a pull number must resolve as a pull rather than as "not found".
    const pull = await storeRepo.pulls.get(String(args.number));
    if (pull) {
      const object = await pullObject(ctx, repo, pull);
      return { ...object, ...(await mergeState(ctx, repo, pull)) };
    }
    throw new Error(
      `Could not resolve to an issue or pull request with the number of ${args.number}.`,
    );
  };

  field(schema, "Issue", "author").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as IssueObject).authorLogin);

  field(schema, "Issue", "assignees").resolve = (source) =>
    userConnection((source as IssueObject).assignees);

  field(schema, "Repository", "assignableUsers").resolve = async (
    source,
    args: { first?: number; query?: string | null },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const wanted = args.query?.trim() ?? "";
    // A named login is the case gh asks about; without one, the profiles Korrekt knows
    // about are the only honest list, and an empty connection is a better answer than a
    // guess that would let a typo through.
    const logins = wanted
      ? [wanted]
      : (await ctx.deps.store.users.list())
          .map((user) => user.login)
          .filter((login) => login !== "");
    const nodes = logins.slice(0, args.first ?? 100).map((login) => ownerObject(ctx, login));
    return {
      nodes,
      totalCount: nodes.length,
      pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
    };
  };

  field(schema, "Repository", "labels").resolve = async (
    source,
    args: { first?: number; query?: string | null },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const all = await ctx.deps.store.repo(repo.key).labels.list();
    // gh label list always sends a query, often empty: an empty one means every label, and
    // anything else is a case-insensitive match on the name, which is what GitHub does.
    const wanted = args.query?.trim().toLowerCase() ?? "";
    const filtered = wanted
      ? all.filter(
          (label) =>
            label.name.toLowerCase().includes(wanted) ||
            (label.description ?? "").toLowerCase().includes(wanted),
        )
      : all;
    return labelConnection(ctx, repo.key, filtered, args.first);
  };

  field(schema, "Query", "user").resolve = (source, args: { login: string }, context) => {
    const ctx = context as GraphQLContext;
    return ownerObject(ctx, String(args.login ?? ""));
  };

  field(schema, "User", "organizations").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const login = (source as { login: string }).login;
    // The groups this person is recorded in, plus the namespaces their claims name — the
    // same two sources `gh org list`'s REST half reads, so the two agree (D25, D32).
    const recorded = (await ctx.deps.store.groups.list())
      .filter((group) => (group.members ?? []).includes(login))
      .map((group) => group.key);
    const claimed = ctx.claims.groups
      .map((claim) => /^korrekt:([^:]+)/.exec(claim)?.[1] ?? "")
      .filter((key) => key !== "");
    const keys = [...new Set([...recorded, ...claimed])].sort();

    const first = Math.min(100, Math.max(1, args.first ?? 30));
    const offset = offsetOf(args.after);
    const page = keys.slice(offset, offset + first);
    return {
      nodes: page.map((key) => ({ ...ownerObject(ctx, key), __typename: "Organization" })),
      totalCount: keys.length,
      pageInfo: {
        hasNextPage: offset + first < keys.length,
        hasPreviousPage: offset > 0,
        endCursor: page.length === first ? String(offset + first) : null,
        startCursor: offset > 0 ? String(offset) : null,
      },
    };
  };

  field(schema, "Issue", "labels").resolve = (source, args: { first?: number }, context) => {
    const issue = source as IssueObject;
    return labelConnection(context as GraphQLContext, issue.key, issue.labels, args.first);
  };

  field(schema, "Issue", "milestone").resolve = async (source, _args, context) => {
    const issue = source as IssueObject;
    const ctx = context as GraphQLContext;
    if (issue.milestoneNumber === undefined) return null;
    const milestone = await ctx.deps.store
      .repo(issue.key)
      .milestones.get(String(issue.milestoneNumber));
    if (!milestone) return null;
    return milestoneObject(ctx, issue.key, milestone);
  };

  field(schema, "Issue", "comments").resolve = async (
    source,
    args: { first?: number; last?: number },
    context,
  ) => {
    const issue = source as IssueObject;
    const ctx = context as GraphQLContext;
    const comments = (await ctx.deps.store.repo(issue.key).comments.list())
      .filter(
        (comment) => comment.subjectType === "issue" && comment.subjectNumber === issue.number,
      )
      .sort((left, right) => left.createdAt - right.createdAt);
    return commentConnection(ctx, issue.key, comments, args);
  };

  field(schema, "Issue", "projectCards").resolve = (source, _args, context) => {
    const issue = source as IssueObject;
    return projectCardsFor(context as GraphQLContext, issue.key, "issue", issue.number);
  };
  field(schema, "Issue", "reactionGroups").resolve = (source, _args, context) => {
    const issue = source as IssueObject;
    return reactionGroups(context as GraphQLContext, issue.key, "issue", issue.number);
  };
  field(schema, "Issue", "editor").resolve = () => null;
  field(schema, "Issue", "isPinned").resolve = () => false;
  field(schema, "Issue", "includesCreatedEdit").resolve = () => false;
  field(schema, "Issue", "viewerDidAuthor").resolve = (source, _args, context) =>
    (source as IssueObject).authorLogin === (context as GraphQLContext).claims.login;

  field(schema, "IssueComment", "author").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as CommentObject).authorLogin);
  field(schema, "IssueComment", "authorAssociation").resolve = () => "MEMBER";
  field(schema, "IssueComment", "viewerDidAuthor").resolve = (source, _args, context) =>
    (source as CommentObject).authorLogin === (context as GraphQLContext).claims.login;
  field(schema, "IssueComment", "includesCreatedEdit").resolve = () => false;
  field(schema, "IssueComment", "isMinimized").resolve = () => false;
  field(schema, "IssueComment", "minimizedReason").resolve = () => null;
  field(schema, "IssueComment", "reactionGroups").resolve = (source, _args, context) => {
    const comment = source as CommentObject;
    return reactionGroups(
      context as GraphQLContext,
      comment.key,
      "comment",
      undefined,
      comment.commentId,
    );
  };

  /**
   * `gh repo create` (captured 2.45.0): one mutation, an owner node id and a visibility.
   *
   * The rule set lives in `createRepositoryRecord`, the same function `POST /user/repos`
   * calls: a second implementation here would be a second place for the audit record,
   * the bootstrapped protection rule and the registry note to fall out of step.
   */
  field(schema, "Mutation", "createRepository").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    // `ownerId` is the node id `gh` read from the owner lookup; an absent one means the
    // caller's own account, which is what `POST /user/repos` implies the same way.
    const owner = loginFromOwnerId(input.ownerId) ?? ctx.claims.login;
    const outcome = await createRepositoryRecord(ctx.deps, {
      owner,
      body: {
        name: input.name,
        description: typeof input.description === "string" ? input.description : "",
        // INTERNAL has no separate level on this substrate (the documented divergence):
        // it is a private repository, not a public one wearing a fourth word.
        private: input.visibility !== "PUBLIC",
      },
      claims: ctx.claims,
      access: await contextAccess(ctx),
      // A GraphQL request has headers, but this resolver is handed none: absent beats a
      // guessed address in an audit record.
      audit: {},
    });
    if (!outcome.ok) throw new Error(outcome.message);
    return {
      repository: await repoObject(ctx, outcome.meta, outcome.repo),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "createIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const repo = await repositoryFromNode(ctx, String(input.repositoryId ?? ""));
    if (!repo || !canWrite(await contextAccess(ctx), repo.key)) throw new Error("Not Found");

    const storeRepo = ctx.deps.store.repo(repo.key);
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const number = await storeRepo.allocate("issue");
    const now = ctx.deps.now();
    const issue: IssueRecord = {
      id: String(number),
      version: 1,
      number,
      title: String(input.title ?? ""),
      body: String(input.body ?? ""),
      state: "open",
      locked: false,
      author: actor,
      assignees: loginsFromIds(Array.isArray(input.assigneeIds) ? input.assigneeIds : []),
      labels: await labelNamesFromIds(
        ctx,
        repo.key,
        Array.isArray(input.labelIds) ? input.labelIds : [],
      ),
      ...(milestoneFromId(input.milestoneId) !== undefined
        ? { milestone: milestoneFromId(input.milestoneId) }
        : {}),
      commentCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await storeRepo.issues.put(issue, 0);

    notify(ctx.deps, {
      logins: issue.assignees,
      actor: actor.login,
      repo: repo.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "assign",
      title: issue.title,
      url: htmlUrl(ctx.deps, `/${repo.key}/issues/${number}`),
    });

    return {
      issue: await issueObject(ctx, repo, issue, storeRepo),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "addComment").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findIssueAsync(ctx, String(input.subjectId ?? ""));
    if (!found) throw new Error("Not Found");

    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const now = ctx.deps.now();
    const comment = {
      id: crypto.randomUUID(),
      version: 1,
      subjectType: "issue" as const,
      subjectNumber: found.issue.number,
      author: actor,
      body: String(input.body ?? ""),
      createdAt: now,
      updatedAt: now,
    };
    await ctx.deps.store.repo(found.key).comments.put(comment, 0);

    notify(ctx.deps, {
      logins: [found.issue.author.login, ...found.issue.assignees],
      actor: actor.login,
      repo: found.key,
      subjectType: "issue",
      subjectNumber: found.issue.number,
      reason: "comment",
      title: found.issue.title,
      url: htmlUrl(ctx.deps, `/${found.key}/issues/${found.issue.number}`),
    });

    return {
      commentEdge: {
        node: commentObject(ctx, found.key, comment),
      },
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  const setIssueState = async (ctx: GraphQLContext, issueId: string, state: "open" | "closed") => {
    const found = await findIssueAsync(ctx, issueId);
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const now = ctx.deps.now();
    const updated = await mutateIssueRecord(repo, found.issue.number, (issue) => ({
      ...issue,
      state,
      ...(state === "closed" ? { closedAt: now } : { closedAt: undefined }),
      updatedAt: now,
    }));
    if (!updated) throw new Error("Not Found");
    return issueObject(ctx, found.repo, updated, repo);
  };

  /**
   * A lockable is an issue or a pull request, told apart by the node id's kind. Both are
   * written through the store, and neither invents a number: the record already exists.
   */
  const setLockable = async (ctx: GraphQLContext, id: string, locked: boolean) => {
    const decoded = decodeNode(id);
    if (!decoded || (decoded.kind !== "Issue" && decoded.kind !== "PullRequest")) {
      throw new Error("Not Found");
    }
    const separator = decoded.rest.lastIndexOf("#");
    if (separator === -1) throw new Error("Not Found");
    const key = decoded.rest.slice(0, separator);
    const number = Number(decoded.rest.slice(separator + 1));
    if (!Number.isInteger(number)) throw new Error("Not Found");
    if (!canWrite(await contextAccess(ctx), key)) throw new Error("Not Found");

    const storeRepo = ctx.deps.store.repo(key);
    const now = ctx.deps.now();
    const meta = await ctx.deps.store.repositories.get(key);
    if (!meta) throw new Error("Not Found");
    const repo = await repoObject(ctx, meta, { defaultBranch: meta.defaultBranch });

    if (decoded.kind === "Issue") {
      const updated = await mutateIssueRecord(storeRepo, number, (issue) => ({
        ...issue,
        locked,
        updatedAt: now,
      }));
      if (!updated) throw new Error("Not Found");
      return issueObject(ctx, repo, updated, storeRepo);
    }

    const pull = (await storeRepo.pulls.list()).find((entry) => entry.number === number);
    if (!pull) throw new Error("Not Found");
    await storeRepo.pulls.put(
      { ...pull, locked, version: pull.version + 1, updatedAt: now },
      pull.version,
    );
    const stored = (await storeRepo.pulls.list()).find((entry) => entry.number === number);
    if (!stored) throw new Error("Not Found");
    return pullObject(ctx, repo, stored);
  };

  field(schema, "Mutation", "closeIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const issue = await setIssueState(ctx, String(args.input.issueId ?? ""), "closed");
    return { issue, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "reopenIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const issue = await setIssueState(ctx, String(args.input.issueId ?? ""), "open");
    return { issue, clientMutationId: args.input.clientMutationId ?? null };
  };

  /**
   * `gh issue lock` and `gh pr lock` speak GraphQL, not the REST lock route. One resolver
   * handles both, because "lockable" is exactly the distinction the CLI makes.
   */
  field(schema, "Mutation", "lockLockable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const locked = await setLockable(ctx, String(args.input.lockableId ?? ""), true);
    return { lockedRecord: locked, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "unlockLockable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const unlocked = await setLockable(ctx, String(args.input.lockableId ?? ""), false);
    return { unlockedRecord: unlocked, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "deleteIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findIssueAsync(ctx, String(args.input.issueId ?? ""));
    if (!found) throw new Error("Not Found");
    if (!canWrite(await contextAccess(ctx), found.key)) throw new Error("Not Found");

    const storeRepo = ctx.deps.store.repo(found.key);
    await storeRepo.issues.delete(found.issue.id, found.issue.version);
    for (const comment of (await storeRepo.comments.list()).filter(
      (entry) => entry.subjectType === "issue" && entry.subjectNumber === found.issue.number,
    )) {
      await storeRepo.comments.delete(comment.id, comment.version);
    }

    const meta = await ctx.deps.store.repositories.get(found.key);
    return {
      repository: meta ? await repoObject(ctx, meta, { defaultBranch: meta.defaultBranch }) : null,
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "updateIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findIssueAsync(ctx, String(input.id ?? ""));
    if (!found) throw new Error("Not Found");

    const repo = ctx.deps.store.repo(found.key);
    const now = ctx.deps.now();
    const updated = await mutateIssueRecord(repo, found.issue.number, async (issue) => {
      const next = { ...issue };
      if (typeof input.title === "string") next.title = input.title;
      if (typeof input.body === "string") next.body = input.body;
      if (input.state === "OPEN" || input.state === "CLOSED") {
        next.state = input.state === "CLOSED" ? "closed" : "open";
        if (next.state === "closed") next.closedAt = now;
        else delete next.closedAt;
      }
      if (Array.isArray(input.labelIds)) {
        next.labels = await labelNamesFromIds(ctx, found.key, input.labelIds);
      }
      if (Array.isArray(input.assigneeIds)) {
        next.assignees = loginsFromIds(input.assigneeIds);
      }
      if (input.milestoneId !== undefined) {
        const number = milestoneFromId(input.milestoneId);
        if (number === undefined) delete next.milestone;
        else next.milestone = number;
      }
      next.updatedAt = now;
      return next;
    });
    if (!updated) throw new Error("Not Found");
    return {
      issue: await issueObject(ctx, found.repo, updated, repo),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  const mutateLabels = async (
    ctx: GraphQLContext,
    labelableId: string,
    labelIds: string[],
    mode: "add" | "remove",
  ) => {
    const found = await findIssueAsync(ctx, labelableId);
    if (found) {
      const repo = ctx.deps.store.repo(found.key);
      const names = await labelNamesFromIds(ctx, found.key, labelIds);
      const updated = await mutateIssueRecord(repo, found.issue.number, (issue) => ({
        ...issue,
        labels:
          mode === "add"
            ? [...new Set([...issue.labels, ...names])]
            : issue.labels.filter((name) => !names.includes(name)),
        updatedAt: ctx.deps.now(),
      }));
      if (!updated) throw new Error("Not Found");
      return issueObject(ctx, found.repo, updated, repo);
    }

    // The id decodes to a PullRequest: a pull is labelable through the same mutation, which
    // is what gh uses for `gh pr edit --add-label` after its updatePullRequest call.
    const pull = await findPullAsync(ctx, labelableId);
    if (!pull) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(pull.key);
    const names = await labelNamesFromIds(ctx, pull.key, labelIds);
    const updated = await mutatePullRecord(repo, pull.pull.number, (record) => ({
      ...record,
      labels:
        mode === "add"
          ? [...new Set([...(record.labels ?? []), ...names])]
          : (record.labels ?? []).filter((name) => !names.includes(name)),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return pullObject(ctx, pull.repo, updated);
  };

  field(schema, "Mutation", "addLabelsToLabelable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const labelable = await mutateLabels(
      ctx,
      String(args.input.labelableId ?? ""),
      Array.isArray(args.input.labelIds) ? args.input.labelIds : [],
      "add",
    );
    return { labelable, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "removeLabelsFromLabelable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const labelable = await mutateLabels(
      ctx,
      String(args.input.labelableId ?? ""),
      Array.isArray(args.input.labelIds) ? args.input.labelIds : [],
      "remove",
    );
    return { labelable, clientMutationId: args.input.clientMutationId ?? null };
  };

  const mutateAssignees = async (
    ctx: GraphQLContext,
    assignableId: string,
    assigneeIds: string[],
    mode: "add" | "remove",
  ) => {
    const found = await findIssueAsync(ctx, assignableId);
    if (found) {
      const repo = ctx.deps.store.repo(found.key);
      const logins = loginsFromIds(assigneeIds);
      const updated = await mutateIssueRecord(repo, found.issue.number, (issue) => ({
        ...issue,
        assignees:
          mode === "add"
            ? [...new Set([...issue.assignees, ...logins])]
            : issue.assignees.filter((login) => !logins.includes(login)),
        updatedAt: ctx.deps.now(),
      }));
      if (!updated) throw new Error("Not Found");
      return issueObject(ctx, found.repo, updated, repo);
    }

    const pull = await findPullAsync(ctx, assignableId);
    if (!pull) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(pull.key);
    const logins = loginsFromIds(assigneeIds);
    const updated = await mutatePullRecord(repo, pull.pull.number, (record) => ({
      ...record,
      assignees:
        mode === "add"
          ? [...new Set([...(record.assignees ?? []), ...logins])]
          : (record.assignees ?? []).filter((login) => !logins.includes(login)),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return pullObject(ctx, pull.repo, updated);
  };

  field(schema, "Mutation", "addAssigneesToAssignable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const assignable = await mutateAssignees(
      ctx,
      String(args.input.assignableId ?? ""),
      Array.isArray(args.input.assigneeIds) ? args.input.assigneeIds : [],
      "add",
    );
    return { assignable, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "removeAssigneesFromAssignable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const assignable = await mutateAssignees(
      ctx,
      String(args.input.assignableId ?? ""),
      Array.isArray(args.input.assigneeIds) ? args.input.assigneeIds : [],
      "remove",
    );
    return { assignable, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Repository", "pullRequests").resolve = (source, args, context) =>
    pullConnection(context as GraphQLContext, source as RepoObject, args);

  field(schema, "Repository", "pullRequest").resolve = async (
    source,
    args: { number: number },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const repo = source as RepoObject;
    const storeRepo = ctx.deps.store.repo(repo.key);
    const pull = await storeRepo.pulls.get(String(args.number));
    // GitHub answers an error for a missing pull; a null made `gh pr view` print a
    // zero-valued record and exit 0, which reads as success.
    if (!pull)
      throw new Error(`Could not resolve to a PullRequest with the number of ${args.number}.`);
    const object = await pullObject(ctx, repo, pull);
    return { ...object, ...(await mergeState(ctx, repo, pull)) };
  };

  /**
   * A commit's signature (0086). The verdict is read the same way REST reads it — the
   * object, then the registered keys — so the badge and the API cannot disagree.
   */
  field(schema, "Commit", "signature").resolve = async (source, _args, context) => {
    const commit = source as { oid?: string; key?: string; repository?: { key?: string } };
    const key = commit.key ?? commit.repository?.key ?? "";
    const oid = commit.oid ?? "";
    if (!key || !oid) return null;
    const ctx = context as GraphQLContext;
    let verdict: Awaited<ReturnType<typeof verifyCommit>>;
    try {
      verdict = await verifyCommit(ctx.deps, key, oid);
    } catch {
      return null;
    }
    if (!verdict.signature) return null;
    return {
      __typename: "GitSignature",
      isValid: verdict.verified,
      wasSignedByGitHub: false,
      state: verdict.verified ? "valid" : (verdict.reason ?? "invalid"),
      email: "",
      payload: verdict.payload ?? "",
      signature: verdict.signature,
      // The signer is the account the key belongs to. No email: the commit's own author
      // address is not what made the signature valid, the key is.
      signer: verdict.login
        ? {
            __typename: "User",
            id: nodeId("User", verdict.login),
            login: verdict.login,
            name: verdict.login,
          }
        : null,
    };
  };

  field(schema, "Commit", "statusCheckRollup").resolve = (source, _args, context) => {
    const commit = source as {
      id?: string;
      oid?: string;
      sha?: string;
      key?: string;
      repository?: { key?: string; nameWithOwner?: string };
    };
    // `gh pr checks` reaches the commit through `pullRequest.commits`, whose node carries
    // `oid` and a `repository` object rather than `id` and `key`. `id` is a node id, not a
    // commit id, so preferring it looked for checks under an opaque string and answered an
    // empty rollup for every pull — the failure `gh pr checks` printed as "no checks".
    const key = commit.key ?? commit.repository?.key ?? commit.repository?.nameWithOwner ?? "";
    const sha = commit.oid ?? commit.sha ?? commit.id ?? "";
    if (!key || !sha) {
      return {
        contexts: {
          nodes: [],
          totalCount: 0,
          pageInfo: {
            hasNextPage: false,
            hasPreviousPage: false,
            endCursor: null,
            startCursor: null,
          },
        },
      };
    }
    return rollupFor(context as GraphQLContext, key, sha);
  };

  field(schema, "PullRequest", "statusCheckRollup").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return rollupFor(context as GraphQLContext, pull.key, pull.headSha);
  };

  field(schema, "CheckRun", "isRequired").resolve = (source) =>
    Boolean((source as { required?: boolean }).required);
  field(schema, "StatusContext", "isRequired").resolve = (source) =>
    Boolean((source as { required?: boolean }).required);

  field(schema, "PullRequest", "author").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as PullObject).authorLogin);

  field(schema, "PullRequest", "headRepositoryOwner").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as PullObject).headRepositoryOwnerLogin);

  field(schema, "PullRequest", "headRepository").resolve = (source) => {
    const pull = source as PullObject;
    // A same-repository head is this repository, which is what a record without `headRepo`
    // means; a cross-repository head is the repository the record names.
    return pull.headRepository ?? pull.repository;
  };

  field(schema, "PullRequest", "mergedBy").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return pull.mergedByLogin ? ownerObject(context as GraphQLContext, pull.mergedByLogin) : null;
  };

  field(schema, "PullRequest", "mergeCommit").resolve = async (source, _args, context) => {
    const pull = source as PullObject;
    // The merge commit is Korrekt's own push (D21), so it is readable here; a record whose
    // object is gone answers null rather than a Commit with a fabricated message.
    if (!pull.mergeCommitOid) return null;
    return (
      (await readCommitObject(context as GraphQLContext, pull.repository, pull.mergeCommitOid)) ??
      null
    );
  };

  field(schema, "PullRequest", "commits").resolve = async (
    source,
    args: { first?: number | null; last?: number | null },
    context,
    info,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const empty = { nodes: [], totalCount: 0 };
    // A head in another repository is not one of this repository's commits, so the walk
    // below cannot start: `/pulls/:n/commits` refuses for the same reason. An empty
    // connection with a true `totalCount` of 0 beats a fabricated single node.
    if (pull.isCrossRepository) return empty;

    // The record's own count, measured when the head moved, is the `totalCount`: the walk
    // below is then only needed to produce `nodes`. Asked for nothing but the count, this
    // resolver reads no commit at all.
    const measured = pull.commitCount;
    const wantsNodes = connectionWantsNodes(info);
    if (!wantsNodes && measured !== undefined) {
      return { nodes: [], totalCount: measured };
    }

    // Nodes are chronological, as GitHub's are: `commits(last: 1)` is the head, which is
    // the query `gh pr checks` sends. With a stored count, `last: n` can stop after n
    // commits from the head; `first: n` is the oldest n and needs the walk to the base.
    const stopAfter =
      measured !== undefined && args.last != null && wantsNodes
        ? Math.min(measured, args.last)
        : undefined;

    try {
      const walked = await walkPullCommits(ctx, pull, stopAfter);
      const chronological = [...walked].reverse();
      const totalCount = measured ?? walked.length;
      let page = chronological;
      // `last` is taken from what was read, not from the total: with a stored count the
      // walk may have stopped after exactly the newest n commits.
      if (args.last != null)
        page = chronological.slice(Math.max(0, chronological.length - args.last));
      else if (args.first != null) page = chronological.slice(0, args.first);

      return {
        nodes: page.map((commit) => ({
          __typename: "PullRequestCommit",
          commit: commitObject(pull.repository, commit),
        })),
        totalCount,
      };
    } catch {
      return empty;
    }
  };

  field(schema, "PullRequest", "reviews").resolve = async (
    source,
    args: { first?: number; last?: number },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const reviews = (await ctx.deps.store.repo(pull.key).reviews.list())
      .filter((review) => review.pullNumber === pull.number)
      .sort((left, right) => left.submittedAt - right.submittedAt);

    const totalCount = reviews.length;
    let page = reviews;
    if (args.last != null) page = reviews.slice(Math.max(0, totalCount - args.last));
    else if (args.first != null) page = reviews.slice(0, args.first);

    return {
      nodes: page.map((review) => ({
        id: nodeId("PullRequestReview", review.id),
        author: ownerObject(ctx, review.author.login),
        authorAssociation: "MEMBER",
        submittedAt: iso(review.submittedAt),
        body: review.body,
        state:
          review.dismissedAt !== undefined
            ? "DISMISSED"
            : review.state === "approved"
              ? "APPROVED"
              : review.state === "changes_requested"
                ? "CHANGES_REQUESTED"
                : "COMMENTED",
        // The object is read by the `commit` field resolver, and only when it is selected:
        // a review list must not pay one commit read per review.
        commitSha: review.commitId,
        repository: pull.repository,
        reactionGroups: [],
      })),
      totalCount,
      pageInfo: {
        hasNextPage: false,
        hasPreviousPage: false,
        endCursor: null,
        startCursor: null,
      },
    };
  };

  field(schema, "PullRequestReview", "commit").resolve = async (source, _args, context) => {
    const review = source as { commitSha?: string; repository?: RepoObject };
    if (!review.commitSha || !review.repository) return null;
    return (
      (await readCommitObject(context as GraphQLContext, review.repository, review.commitSha)) ??
      null
    );
  };

  const reviewsResolver = field(schema, "PullRequest", "reviews").resolve;
  field(schema, "PullRequest", "latestReviews").resolve = (source, args, context, info) =>
    reviewsResolver
      ? reviewsResolver(source, { first: (args as { first?: number }).first }, context, info)
      : {
          nodes: [],
          totalCount: 0,
          pageInfo: {
            hasNextPage: false,
            hasPreviousPage: false,
            endCursor: null,
            startCursor: null,
          },
        };

  field(schema, "PullRequest", "baseRef").resolve = (source) => {
    const pull = source as PullObject;
    return {
      __typename: "Ref",
      id: nodeId("Ref", `${pull.key}:refs/heads/${pull.baseRefName}`),
      name: pull.baseRefName,
      prefix: "refs/heads/",
      // The oid the record holds; `Ref.target` reads the commit when the field is asked
      // for, so a pull list that only wants ref names pays nothing.
      targetSha: pull.baseSha,
      repository: pull.repository,
    };
  };

  field(schema, "PullRequest", "headRef").resolve = (source) => {
    const pull = source as PullObject;
    return {
      __typename: "Ref",
      id: nodeId("Ref", `${pull.key}:refs/heads/${pull.headRefName}`),
      name: pull.headRefName,
      prefix: "refs/heads/",
      targetSha: pull.headSha,
      repository: pull.repository,
    };
  };

  field(schema, "StatusContext", "isRequired").resolve = () => false;
  field(schema, "CheckRun", "isRequired").resolve = () => false;

  field(schema, "Ref", "branchProtectionRule").resolve = async (source, _args, context) => {
    const ref = source as { name: string; repository: RepoObject };
    const ctx = context as GraphQLContext;
    const refname = `refs/heads/${ref.name}`;
    const rule = (await ctx.deps.store.repo(ref.repository.key).protections.list()).find(
      (candidate) =>
        candidate.pattern.endsWith("*")
          ? refname.startsWith(candidate.pattern.slice(0, -1))
          : candidate.pattern === refname,
    );
    if (!rule) return null;
    return {
      requiresStrictStatusChecks: rule.requireUpToDate,
      requiresApprovingReviews: rule.requiredApprovals > 0,
      requiredApprovingReviewCount: rule.requiredApprovals,
    };
  };

  /**
   * A pull's labels are read off the record and joined through the repository's label
   * bucket, exactly as an issue's are. The empty answer is then "nothing on the record",
   * not a constant that would keep saying so after the write path starts storing them.
   */
  const pullLabels = async (ctx: GraphQLContext, pull: PullObject) => {
    const storeRepo = ctx.deps.store.repo(pull.key);
    const record = await storeRepo.pulls.get(String(pull.number));
    const names = (record as { labels?: string[] } | undefined)?.labels ?? [];
    return Promise.all(
      names.map(
        async (name) =>
          (await storeRepo.labels.get(name)) ?? {
            id: name,
            name,
            color: "ededed",
            description: "",
            version: 1,
          },
      ),
    );
  };

  field(schema, "PullRequest", "reviewRequests").resolve = async (source, _args, context) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const record = await ctx.deps.store.repo(pull.key).pulls.get(String(pull.number));
    const logins = record?.requestedReviewers ?? [];
    const teams = record?.requestedTeams ?? [];
    const nodes = [
      ...logins.map((login) => ({
        // A reviewer is a person, even when the login also names a group (D32 routing).
        requestedReviewer: { __typename: "User", id: nodeId("User", login), login, name: login },
      })),
      ...teams.map((id) => {
        const [owner = id, slug = id] = id.split("/");
        return {
          requestedReviewer: {
            __typename: "Team",
            organization: { ...ownerObject(ctx, owner), __typename: "Organization" },
            name: slug,
            slug,
          },
        };
      }),
    ];
    return { nodes, totalCount: nodes.length };
  };

  field(schema, "PullRequest", "assignees").resolve = async (source, _args, context) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const record = await ctx.deps.store.repo(pull.key).pulls.get(String(pull.number));
    // The REST pull JSON answers `[]` here too: a record that names assignees wins, and
    // otherwise the people the pull does name are the reviewers it is waiting on.
    const assignees = (record as { assignees?: string[] } | undefined)?.assignees;
    return userConnection(assignees ?? record?.requestedReviewers ?? []);
  };

  field(schema, "PullRequest", "labels").resolve = async (
    source,
    args: { first?: number },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    return labelConnection(ctx, pull.key, await pullLabels(ctx, pull), args.first);
  };

  field(schema, "PullRequest", "comments").resolve = async (
    source,
    args: { first?: number; last?: number },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const comments = (await ctx.deps.store.repo(pull.key).comments.list())
      .filter((comment) => comment.subjectType === "pull" && comment.subjectNumber === pull.number)
      .sort((left, right) => left.createdAt - right.createdAt);
    return commentConnection(ctx, pull.key, comments, args);
  };
  field(schema, "PullRequest", "reactionGroups").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return reactionGroups(context as GraphQLContext, pull.key, "issue", pull.number);
  };
  field(schema, "PullRequest", "projectCards").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return projectCardsFor(context as GraphQLContext, pull.key, "pull", pull.number);
  };
  const emptyProjectItems = () => ({
    nodes: [],
    totalCount: 0,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  });
  field(schema, "PullRequest", "projectItems").resolve = emptyProjectItems;
  field(schema, "Issue", "projectItems").resolve = emptyProjectItems;
  field(schema, "PullRequest", "milestone").resolve = () => null;
  field(schema, "PullRequest", "autoMergeRequest").resolve = () => null;
  field(schema, "PullRequest", "editor").resolve = () => null;

  field(schema, "PullRequest", "files").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const empty = {
      nodes: [],
      totalCount: 0,
      pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
    };
    // A head in another repository cannot be diffed here: its base commit is not in this
    // repository's object store, the same reason a cross-repository merge is refused. An
    // empty list with that reason in the hand-off beats inventing a diff.
    if (pull.isCrossRepository) return empty;

    try {
      const bases = await ctx.deps.enroute.findMergeBases(
        pull.repository.key,
        pull.headSha,
        pull.baseSha,
      );
      const base = bases.baseCommitIds[0] ?? pull.baseSha;
      const diff = await ctx.deps.enroute.diffCommit(pull.repository.key, pull.headSha, base);
      // The same renderer `GET /pulls/:n/files` counts with, so the numbers here and there
      // are the same numbers and not two implementations that drift (D8's argument).
      const rendered = await renderChanges(ctx.deps, pull.repository.key, diff.changes);
      const first = Math.min(100, Math.max(1, args.first ?? 100));
      const offset = offsetOf(args.after);
      const nodes = diff.changes.slice(offset, offset + first).map((change, index) => {
        const stat = rendered.stats[offset + index];
        return {
          __typename: "PullRequestChangedFile",
          path: change.path,
          changeType: changeTypeOf(change),
          // `renderChanges` stops at a file and a byte budget. Past that point the file was
          // not measured, and null says so where REST's `?? 0` would report a zero it never
          // looked at.
          additions: stat ? stat.additions : null,
          deletions: stat ? stat.deletions : null,
          changes: stat ? stat.additions + stat.deletions : null,
        };
      });
      return {
        nodes,
        totalCount: diff.changes.length,
        pageInfo: {
          hasNextPage: offset + first < diff.changes.length,
          hasPreviousPage: offset > 0,
          endCursor: nodes.length === first ? String(offset + first) : null,
          startCursor: offset > 0 ? String(offset) : null,
        },
      };
    } catch {
      return empty;
    }
  };

  field(schema, "Mutation", "createPullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    // Read on the target, write on the branch being proposed: a head elsewhere is a write on
    // that repository, exactly as in the REST route, and never on the repository being proposed to.
    const repo = await repositoryFromNode(ctx, String(input.repositoryId ?? ""));
    if (!repo) throw new Error("Not Found");

    const baseRef = String(input.baseRefName ?? "");
    const headRefName = String(input.headRefName ?? "");
    if (!baseRef || !headRefName) {
      throw new Error("baseRefName and headRefName must name two branches");
    }

    let headInput = headRefName;
    if (input.headRepositoryId) {
      const named = await repositoryFromNode(ctx, String(input.headRepositoryId));
      if (!named) throw new Error("Head repository not found");
      if (!headRefName.includes(":")) headInput = `${named.key}:${headRefName}`;
    }

    const resolved = await resolvePullHead(
      ctx.deps,
      ctx.claims,
      await contextAccess(ctx),
      repo.key,
      headInput,
    );
    if (!resolved.ok) throw new Error(resolved.message);
    const head = resolved.head;
    const crossRepository = head.repoKey !== repo.key;

    if (head.ref === baseRef && !crossRepository) {
      throw new Error("baseRefName and headRefName must name two branches");
    }
    if (!canWrite(await contextAccess(ctx), head.repoKey)) {
      throw new Error(`You do not have write access to ${head.repoKey}.`);
    }

    const baseSha = await branchShaFor(ctx, repo.key, baseRef);
    if (!baseSha) throw new Error("Branch not found");
    const headSha = head.sha;

    const repoStore = ctx.deps.store.repo(repo.key);
    const number = await repoStore.allocate("pull");
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const now = ctx.deps.now();
    const pull: PullRecord = {
      id: String(number),
      version: 1,
      number,
      title: String(input.title ?? ""),
      body: String(input.body ?? ""),
      state: "open",
      draft: input.draft === true,
      author: actor,
      headRef: head.ref,
      headSha,
      // Absent for a branch here; see `PullRecord.headRepo`.
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
      baseRef,
      baseSha,
      createdAt: now,
      updatedAt: now,
    };
    await repoStore.pulls.put(pull, 0);

    // `gh pr create` comes through here, not through the REST route, so a `pull_request`
    // pipeline has to start from this path too or the command every reviewer uses would
    // open a pull request with no check on it. A head in another repository starts no run,
    // for the reasons written at the REST route: the pipeline and the commit are in that
    // repository and the checks of a run land there, while this pull request's gate reads here.
    if (!crossRepository) {
      await createPullRequestTrigger(ctx.deps)({
        repoKey: repo.key,
        number,
        headRef: head.ref,
        headSha,
        baseRef,
        baseSha,
      });
    }

    return {
      pullRequest: await pullObject(ctx, repo, pull),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "closePullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      state: "closed",
      closedAt: ctx.deps.now(),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    // 0056: `gh pr close` arrives here, so this is the close path a proposal actually
    // takes. The branch and the pull request are closed together, or the 1:1 mapping
    // (0054) leaves a branch nobody owns and a quota slot nobody freed.
    await deleteProposalBranch(ctx.deps.enroute, found.key, updated);
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "reopenPullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    if (found.pull.state === "merged") throw new Error("A merged pull request cannot be reopened");
    // 0056: closing a proposal deleted its branch, so there is nothing to reopen.
    if (isProposalRef(proposalRef(found.pull.headRef))) {
      throw new Error(
        "A closed proposal cannot be reopened; push the branch again to open a new one",
      );
    }
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      state: "open",
      closedAt: undefined,
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "markPullRequestReadyForReview").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      draft: false,
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "convertPullRequestToDraft").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      draft: true,
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  /**
   * One merge implementation, one set of gates. This used to re-implement the checks —
   * approvals were copied, required status checks were not — which is precisely how a
   * GraphQL caller gets to bypass a rule the REST caller cannot. It now calls the same
   * `mergePullRequest` the REST route and the merge queue use.
   */
  field(schema, "Mutation", "mergePullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");

    const method = String(input.mergeMethod ?? "SQUASH");
    if (method !== "SQUASH") throw new Error("Korrekt supports squash merges only");

    const outcome = await mergePullRequest(
      ctx.deps,
      found.key,
      found.pull,
      actorFromClaims(ctx.claims, ctx.deps.publicUrl),
      {
        ...(input.expectedHeadOid ? { expectedHeadSha: String(input.expectedHeadOid) } : {}),
        ...(input.commitHeadline ? { commitTitle: String(input.commitHeadline) } : {}),
        ...(input.commitBody ? { commitMessage: String(input.commitBody) } : {}),
      },
    );
    if (!outcome.ok) throw new Error(outcome.message);

    return {
      pullRequest: await pullObject(ctx, found.repo, outcome.pull),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "requestReviews").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, found.pull),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "updatePullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const newBase = typeof input.baseRefName === "string" ? input.baseRefName : found.pull.baseRef;
    const baseSha =
      newBase !== found.pull.baseRef
        ? await branchShaFor(ctx, found.key, newBase)
        : found.pull.baseSha;
    if (!baseSha) throw new Error("The base branch does not exist");
    const updated = await mutatePullRecord(repo, found.pull.number, async (pull) => ({
      ...pull,
      title: typeof input.title === "string" ? input.title : pull.title,
      body: typeof input.body === "string" ? input.body : pull.body,
      baseRef: newBase,
      baseSha,
      ...(Array.isArray(input.assigneeIds)
        ? { assignees: loginsFromIds(input.assigneeIds.map(String)) }
        : {}),
      ...(Array.isArray(input.labelIds)
        ? { labels: await labelNamesFromIds(ctx, found.key, input.labelIds.map(String)) }
        : {}),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "addPullRequestReview").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const state =
      input.event === "APPROVE"
        ? "approved"
        : input.event === "REQUEST_CHANGES"
          ? "changes_requested"
          : "commented";
    const now = ctx.deps.now();
    const review: ReviewRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: found.pull.number,
      author: actor,
      state,
      body: String(input.body ?? ""),
      commitId: found.pull.headSha,
      submittedAt: now,
    };
    await repo.reviews.put(review, 0);

    if (Array.isArray(input.comments)) {
      for (const comment of input.comments) {
        if (!comment || typeof comment.path !== "string" || typeof comment.body !== "string")
          continue;
        await repo.reviewComments.put(
          {
            id: crypto.randomUUID(),
            version: 1,
            pullNumber: found.pull.number,
            reviewId: review.id,
            author: actor,
            path: comment.path,
            ...(typeof comment.line === "number" ? { line: comment.line } : {}),
            ...(comment.side === "LEFT" || comment.side === "RIGHT" ? { side: comment.side } : {}),
            body: comment.body,
            createdAt: now,
          },
          0,
        );
      }
    }

    return {
      pullRequestReview: {
        id: nodeId("PullRequestReview", review.id),
        author: ownerObject(ctx, actor.login),
        authorAssociation: "MEMBER",
        submittedAt: iso(now),
        body: review.body,
        state:
          state === "approved"
            ? "APPROVED"
            : state === "changes_requested"
              ? "CHANGES_REQUESTED"
              : "COMMENTED",
        commitSha: review.commitId,
        repository: found.repo,
        reactionGroups: [],
      },
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "addPullRequestReviewComment").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const comment = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: found.pull.number,
      author: actor,
      path: String(input.path ?? ""),
      ...(typeof input.line === "number" ? { line: input.line } : {}),
      ...(input.side === "LEFT" || input.side === "RIGHT" ? { side: input.side } : {}),
      body: String(input.body ?? ""),
      createdAt: ctx.deps.now(),
    };
    await ctx.deps.store.repo(found.key).reviewComments.put(comment, 0);
    return {
      comment: {
        id: nodeId("PullRequestReviewComment", comment.id),
        url: `${ctx.deps.publicUrl}/${found.key}/pull/${found.pull.number}`,
        body: comment.body,
        path: comment.path,
        ...(comment.line !== undefined ? { line: comment.line } : {}),
        ...(comment.side ? { side: comment.side } : {}),
        author: ownerObject(ctx, actor.login),
        createdAt: iso(comment.createdAt),
      },
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  return schema;
}

export async function executeGraphQL(
  schema: GraphQLSchema,
  input: { query: string; variables?: Record<string, unknown>; operationName?: string },
  context: GraphQLContext,
): Promise<{ data?: unknown; errors?: readonly unknown[] }> {
  return graphql({
    schema,
    source: input.query,
    variableValues: input.variables,
    operationName: input.operationName,
    contextValue: context,
  });
}
