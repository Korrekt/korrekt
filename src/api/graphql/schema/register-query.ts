import { type GraphQLSchema } from "graphql";

import {
  compareSubjects,
  matchesSearchQuery,
  parseSearchQuery,
  type SearchSubject,
} from "../../../lib/search-query";
import { decodeNode, field, offsetOf, type GraphQLContext } from "./core";
import { issueObject } from "./objects/issue-connection";
import { connection } from "./objects/owner-connection";
import { mergeState, pullObject } from "./objects/pull";
import { findIssueAsync, findPullAsync } from "./objects/records";
import {
  ownerObject,
  repositoryFromNode,
  repositoryObject,
  type OwnerObject,
} from "./objects/repository";
import {
  discussionOf,
  mentionedLogins,
  reviewerLogins,
  searchConnection,
  searchRepoAllowed,
  searchableRepository,
} from "./search";

export function registerQuery(schema: GraphQLSchema): void {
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
}
