import type { Hono } from "hono";

import {
  compareSubjects,
  hasQualifier,
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  textFields,
  type SearchSubject,
} from "../../../lib/search-query";
import type { SearchField } from "../../../store/search-index";
import {
  accessOf,
  canRead,
  paginate,
  pagination,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import {
  addThread,
  issueSearchJson,
  loadSome,
  mentionedLogins,
  repoAllowed,
  threadOf,
  type ThreadEntry,
} from "./shared";

export function registerIssueSearch(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/search/issues", async (c) => {
    const claims = c.get("claims");
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const viewer = claims.login;
    const matched: Array<{
      subject: SearchSubject;
      build: () => Promise<Record<string, unknown>>;
    }> = [];

    // `in:` narrows the fields the terms are read from. An `in:` naming a field an issue
    // cannot answer makes a text query match nothing, not everything — the parser's rule.
    const fieldsForTerms = query.terms.length > 0 ? textFields(query, "issue") : null;
    if (query.terms.length > 0 && fieldsForTerms === null) {
      return sendJson(c, { total_count: 0, incomplete_results: false, items: [] });
    }
    const indexFields: SearchField[] = (fieldsForTerms ?? ["title", "body", "comments"]).map(
      (field) => (field === "comments" ? "comment" : (field as "title" | "body")),
    );
    const commentsInText = fieldsForTerms === null || fieldsForTerms.includes("comments");
    const needsComments =
      (query.terms.length > 0 && commentsInText) ||
      hasQualifier(query, "mentions") ||
      query.sort?.field === "comments";
    const needsMilestones = hasQualifier(query, "milestone");
    const needsReviews = hasQualifier(query, "reviewed-by");

    // The n-gram index (0070) nominates subjects that could contain the terms. It is a
    // filter, never the answer: the same matcher still decides. Without the index (the
    // JSONL test double) or for a term too short to be an n-gram, `candidates` stays
    // undefined and the route scans, which is the old behaviour.
    const indexedStore = deps.store as {
      searchIssueCandidates?: (input: {
        terms: string[];
        fields: SearchField[];
        scope?: string;
      }) => Promise<Map<string, { issues: Set<string>; pulls: Set<string> }> | undefined>;
      searchIndexedComments?: (input: {
        scope: string;
        subjects: Array<{ kind: "issue" | "pull"; subject: string }>;
      }) => Promise<Map<string, Array<{ id: string; author: string; text: string }>>>;
    };
    const repos = queryValues(query, "repo");
    // The scope filter is only an optimisation, and it compares exactly. A `repo:` whose
    // spelling differs from the registry still matches through `repoAllowed`'s
    // case-insensitive comparison, so it must not be pushed into the index as a filter.
    const onlyRepo = repos.positive[0];
    const singleScope =
      repos.positive.length === 1 &&
      repos.negative.length === 0 &&
      onlyRepo !== undefined &&
      deps.registry.has(onlyRepo)
        ? onlyRepo
        : undefined;
    const candidates =
      query.terms.length > 0 && indexedStore.searchIssueCandidates
        ? await indexedStore.searchIssueCandidates({
            terms: query.terms,
            fields: indexFields,
            ...(singleScope ? { scope: singleScope } : {}),
          })
        : undefined;

    for (const key of deps.registry.keys()) {
      if (!repoAllowed(query, key)) continue;
      const meta = await deps.store.repositories.get(key);
      // A repository with no metadata is private; search must not disclose it.
      if (!meta || !canRead(await accessOf(c), key, meta)) continue;

      const narrowed = candidates?.get(key);
      // The terms appear nowhere in this repository's issues, pulls or comments.
      if (candidates && !narrowed) continue;
      const issueIds = narrowed?.issues;
      const pullIds = narrowed?.pulls;

      const repo = deps.store.repo(key);
      const threadMap = new Map<string, ThreadEntry>();
      const thread = (kind: "issue" | "pull", number: number) => threadOf(threadMap, kind, number);

      if (needsComments) {
        if (candidates && issueIds && pullIds && indexedStore.searchIndexedComments) {
          const indexed = await indexedStore.searchIndexedComments({
            scope: key,
            subjects: [
              ...[...issueIds].map((subject) => ({ kind: "issue" as const, subject })),
              ...[...pullIds].map((subject) => ({ kind: "pull" as const, subject })),
            ],
          });
          for (const [threadKey, list] of indexed) {
            const [kind, number] = threadKey.split(":");
            if (kind !== "issue" && kind !== "pull") continue;
            for (const comment of list) {
              addThread(threadMap, kind, Number(number), comment.text, comment.author, viewer);
            }
          }
        } else {
          // Read each collection once. The old loop asked every issue for its comments,
          // which is quadratic in the discussion and was the larger half of the cost.
          for (const comment of await repo.comments.list()) {
            addThread(
              threadMap,
              comment.subjectType,
              comment.subjectNumber,
              comment.body,
              comment.author.login,
              viewer,
            );
          }
          for (const comment of await repo.reviewComments.list()) {
            addThread(
              threadMap,
              "pull",
              comment.pullNumber,
              comment.body,
              comment.author.login,
              viewer,
            );
          }
        }
      }

      const milestones = needsMilestones
        ? new Map((await repo.milestones.list()).map((item) => [item.number, item.title]))
        : new Map<number, string>();

      for (const issue of await loadSome(repo.issues, issueIds)) {
        const discussion = thread("issue", issue.number);
        const texts = discussion.texts;
        const bodyMentions =
          issue.author.login.toLowerCase() === viewer.toLowerCase()
            ? []
            : mentionedLogins(issue.body);
        const subject: SearchSubject = {
          kind: "issue",
          repo: key,
          title: issue.title,
          body: issue.body,
          comments: texts,
          state: issue.state,
          author: issue.author.login,
          assignees: issue.assignees,
          labels: issue.labels,
          // An issue without a milestone is answerable ("none"), unlike a pull request,
          // which has no milestone field at all.
          milestone: issue.milestone === undefined ? "" : (milestones.get(issue.milestone) ?? ""),
          milestoneNumber: issue.milestone ?? 0,
          // `gh status` sends `archived:false` in every section, so a subject without the
          // flag would exclude itself from a query meant to include it.
          archived: meta.archived,
          mentions: [...bodyMentions, ...discussion.mentions],
          createdAt: issue.createdAt,
          updatedAt: issue.updatedAt,
          commentCount: texts.length,
        };
        if (!matchesSearchQuery(query, subject, { viewer })) continue;
        matched.push({
          subject,
          build: () => issueSearchJson(deps, key, issue, false, texts.length),
        });
      }

      const reviewedBy = new Map<number, string[]>();
      if (needsReviews) {
        for (const review of await repo.reviews.list()) {
          const logins = reviewedBy.get(review.pullNumber) ?? [];
          logins.push(review.author.login);
          reviewedBy.set(review.pullNumber, logins);
        }
      }

      for (const pull of await loadSome(repo.pulls, pullIds)) {
        const discussion = thread("pull", pull.number);
        const texts = discussion.texts;
        const bodyMentions =
          pull.author.login.toLowerCase() === viewer.toLowerCase()
            ? []
            : mentionedLogins(pull.body);
        // `PullRecord` carries labels and assignees but no milestone, so `label:` and
        // `assignee:` are answerable for a pull and `milestone:` excludes it rather than
        // matching everything — the same shape the issue subject has.
        const subject: SearchSubject = {
          kind: "pull",
          repo: key,
          title: pull.title,
          body: pull.body,
          comments: texts,
          state: pull.state,
          draft: pull.draft,
          author: pull.author.login,
          labels: pull.labels ?? [],
          assignees: pull.assignees ?? [],
          archived: meta.archived,
          requestedReviewers: pull.requestedReviewers ?? [],
          reviewedBy: reviewedBy.get(pull.number) ?? [],
          mentions: [...bodyMentions, ...discussion.mentions],
          createdAt: pull.createdAt,
          updatedAt: pull.updatedAt,
          commentCount: texts.length,
        };
        if (!matchesSearchQuery(query, subject, { viewer })) continue;
        matched.push({
          subject,
          build: () =>
            issueSearchJson(
              deps,
              key,
              {
                number: pull.number,
                title: pull.title,
                body: pull.body,
                state: pull.state,
                author: pull.author,
                labels: pull.labels ?? [],
                assignees: pull.assignees ?? [],
                createdAt: pull.createdAt,
                updatedAt: pull.updatedAt,
                ...(pull.closedAt ? { closedAt: pull.closedAt } : {}),
              },
              true,
              texts.length,
            ),
        });
      }
    }

    matched.sort((left, right) => compareSubjects(query, left.subject, right.subject));
    const page = pagination(c);
    setLink(c, matched.length, page);
    // Build only the page: a search that matched thousands of rows answered with thirty,
    // and rendering every match only to drop most of it is work no client asked for.
    const items = await Promise.all(paginate(matched, page).map((entry) => entry.build()));
    return sendJson(c, {
      total_count: matched.length,
      incomplete_results: false,
      items,
    });
  });
}
