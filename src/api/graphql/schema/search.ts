import { queryValues, type SearchQuery } from "../../../lib/search-query";
import { type RepoStore } from "../../../store/types";
import { canRead, metaFor } from "../../v3/helpers";
import { contextAccess, cursorOf, type GraphQLContext } from "./core";
import { repoObject, type RepoObject } from "./objects/repository";

/** `@login` references in a body or comment, for `mentions:`. Mirrors `src/api/v3/search.ts`. */
export function mentionedLogins(text: string): string[] {
  const logins = new Set<string>();
  for (const match of text.matchAll(/@([a-z0-9][a-z0-9-]*)/gi)) {
    if (match[1]) logins.add(match[1]);
  }
  return [...logins];
}

/** Whether a repository key passes the `repo:` pre-filter, so the scan stays small. */
export function searchRepoAllowed(query: SearchQuery, key: string): boolean {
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
export async function discussionOf(bucket: RepoStore, viewer: string) {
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
export async function reviewerLogins(bucket: RepoStore): Promise<Map<number, string[]>> {
  const reviewedBy = new Map<number, string[]>();
  for (const review of await bucket.reviews.list()) {
    const logins = reviewedBy.get(review.pullNumber) ?? [];
    logins.push(review.author.login);
    reviewedBy.set(review.pullNumber, logins);
  }
  return reviewedBy;
}

/** The repository a search would show, or undefined when it is gone or unreadable. */
export async function searchableRepository(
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
export function searchConnection(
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
