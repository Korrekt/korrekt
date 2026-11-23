import type { Hono } from "hono";

import {
  compareSubjects,
  hasQualifier,
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  resolveLogin,
  textFields,
  type SearchQuery,
  type SearchSubject,
} from "../../lib/search-query";
import { type Collection, type Versioned, visibilityOf } from "../../store/types";
import type { SearchField } from "../../store/search-index";
import {
  accessOf,
  apiUrl,
  canRead,
  htmlUrl,
  iso,
  metaFor,
  nodeId,
  numericId,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

/** `@login` references in a body or comment, for `mentions:`. */
function mentionedLogins(text: string): string[] {
  const logins = new Set<string>();
  for (const match of text.matchAll(/@([a-z0-9][a-z0-9-]*)/gi)) {
    if (match[1]) logins.add(match[1]);
  }
  return [...logins];
}

/** Whether a repository key passes the `repo:` pre-filter, so the scan stays small. */
function repoAllowed(query: SearchQuery, key: string): boolean {
  const { positive, negative } = queryValues(query, "repo");
  const lower = key.toLowerCase();
  if (negative.some((value) => value.toLowerCase() === lower)) return false;
  return positive.length === 0 || positive.some((value) => value.toLowerCase() === lower);
}

async function issueSearchJson(
  deps: ApiDeps,
  repo: string,
  issue: {
    number: number;
    title: string;
    body: string;
    state: string;
    author: { login: string };
    labels: string[];
    assignees: string[];
    createdAt: number;
    updatedAt: number;
    closedAt?: number;
  },
  pull?: boolean,
  commentCount = 0,
) {
  const url = apiUrl(deps, `/repos/${repo}/issues/${issue.number}`);
  return {
    url,
    repository_url: apiUrl(deps, `/repos/${repo}`),
    labels_url: `${url}/labels{/name}`,
    comments_url: `${url}/comments`,
    events_url: `${url}/events`,
    html_url: htmlUrl(deps, `/${repo}/${pull ? "pull" : "issues"}/${issue.number}`),
    id: numericId(`${pull ? "pull" : "issue"}:${repo}:${issue.number}`),
    node_id: nodeId(pull ? "PullRequest" : "Issue", `${repo}#${issue.number}`),
    number: issue.number,
    title: issue.title,
    user: await userJson(deps, issue.author.login),
    labels: issue.labels.map((name) => ({
      id: numericId(`label:${repo}:${name}`),
      name,
      color: "ededed",
      default: false,
      description: "",
    })),
    // A merged pull request is closed, as GitHub reports it; `merged_at` is what says
    // it merged, and `is:merged` is handled by the query matcher.
    state: issue.state === "open" ? "open" : "closed",
    locked: false,
    assignee: issue.assignees[0] ? await userJson(deps, issue.assignees[0]) : null,
    assignees: await Promise.all(issue.assignees.map((login) => userJson(deps, login))),
    milestone: null,
    comments: commentCount,
    created_at: iso(issue.createdAt),
    updated_at: iso(issue.updatedAt),
    closed_at: issue.closedAt ? iso(issue.closedAt) : null,
    body: issue.body,
    ...(pull
      ? {
          pull_request: {
            url: apiUrl(deps, `/repos/${repo}/pulls/${issue.number}`),
            html_url: htmlUrl(deps, `/${repo}/pull/${issue.number}`),
            diff_url: apiUrl(deps, `/repos/${repo}/pulls/${issue.number}.diff`),
            patch_url: apiUrl(deps, `/repos/${repo}/pulls/${issue.number}.patch`),
          },
        }
      : {}),
  };
}

interface CodeFilters {
  text: string;
  repo?: string;
  path?: string;
}

function parseCodeQuery(raw: string): CodeFilters {
  const filters: CodeFilters = { text: "" };
  const words: string[] = [];
  for (const part of raw.split(/\s+/)) {
    if (part === "") continue;
    const [qualifier, ...rest] = part.split(":");
    const value = rest.join(":");
    if (value && qualifier === "repo") filters.repo = value;
    else if (value && qualifier === "path") filters.path = value.toLowerCase();
    else if (value && qualifier === "language") {
      // Language is a hint; the scan is textual, so it does not narrow files.
    } else words.push(part);
  }
  filters.text = words.join(" ").toLowerCase();
  return filters;
}

function snippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 120);
  const end = Math.min(text.length, index + length + 120);
  return text.slice(start, end);
}

/** Bounds every scan (D27): an index can come later, a runaway query cannot. */
const MAX_RESULTS = 100;
const MAX_COMMITS = 500;
const MAX_FILES = 500;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024;

/**
 * Fetch the candidates the index nominated. A broad term can name most of a repository,
 * and then one scan beats thousands of point reads; a selective term is the other way.
 */
async function loadSome<T extends Versioned>(
  collection: Collection<T>,
  ids: Set<string> | undefined,
): Promise<T[]> {
  if (ids === undefined) return collection.list();
  if (ids.size === 0) return [];
  // A term that appears everywhere nominates most of the repository; one ordered read
  // is then cheaper than the chunks. A selective term is the other way round.
  if (ids.size > 20_000) return (await collection.list()).filter((record) => ids.has(record.id));
  return collection.listByIds([...ids]);
}

export function registerSearchRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/search/code", async (c) => {
    const claims = c.get("claims");
    const filters = parseCodeQuery(c.req.query("q") ?? "");

    if (filters.text.length < 2) {
      return sendJson(c, { total_count: 0, incomplete_results: false, items: [] });
    }

    const items: Array<Record<string, unknown>> = [];
    let files = 0;
    let bytes = 0;
    let incomplete = false;

    for (const key of deps.registry.keys()) {
      if (filters.repo && key !== filters.repo) continue;
      if (items.length >= MAX_RESULTS || files >= MAX_FILES || bytes >= MAX_BYTES) {
        incomplete = true;
        break;
      }

      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;

      let branch = meta.defaultBranch;
      let branchSha: string | undefined;
      try {
        const refs = await deps.enroute.listRefs(key);
        branch = refs.defaultBranch.replace(/^refs\/heads\//, "") || branch;
        branchSha = refs.refs.find((ref) => ref.name === refs.defaultBranch)?.objectId;
      } catch {
        continue;
      }

      let tree;
      try {
        tree = await deps.enroute.listTree(key, branchSha ?? branch);
      } catch {
        continue;
      }
      if (tree.entries.length > 2000) incomplete = true;

      for (const entry of tree.entries.slice(0, 2000)) {
        if (items.length >= MAX_RESULTS || files >= MAX_FILES || bytes >= MAX_BYTES) {
          incomplete = true;
          break;
        }
        if (entry.kind !== "blob") continue;
        if (filters.path && !entry.path.toLowerCase().includes(filters.path)) continue;

        files++;
        let object;
        try {
          object = await deps.enroute.getObject(key, entry.objectId, {
            maxBytes: MAX_FILE_BYTES,
          });
        } catch {
          continue;
        }
        if (object.header.kind !== "blob") continue;
        bytes += object.data.length;
        if (object.data.subarray(0, 8000).includes(0)) continue;

        const text = new TextDecoder().decode(object.data);
        const index = text.toLowerCase().indexOf(filters.text);
        if (index === -1) continue;

        const fragment = snippet(text, index, filters.text.length);
        const offset = Math.max(0, index - 120);
        const line = text.slice(0, index).split("\n").length;
        const url = apiUrl(deps, `/repos/${key}/contents/${entry.path}`);
        items.push({
          name: entry.path.split("/").pop() ?? entry.path,
          path: entry.path,
          sha: entry.objectId,
          url,
          html_url: htmlUrl(deps, `/${key}/blob/${branch}/${entry.path}#L${line}`),
          git_url: apiUrl(deps, `/repos/${key}/git/blobs/${entry.objectId}`),
          repository: await repositoryJson(deps, meta, repo, claims),
          score: 1,
          text_matches: [
            {
              object_url: url,
              object_type: "FileContent",
              property: "content",
              fragment,
              matches: [
                {
                  text: text.slice(index, index + filters.text.length),
                  indices: [index - offset, index - offset + filters.text.length],
                },
              ],
            },
          ],
        });
      }
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: incomplete,
      items: paginate(items, page),
    });
  });

  /**
   * `gh search commits`. A bounded scan of each readable repository's default branch, in
   * the same spirit as code search (D27): no commit index, a documented cap, and
   * `incomplete_results` telling the caller the cap was hit rather than pretending the
   * answer is exhaustive.
   */
  api.get("/search/commits", async (c) => {
    const claims = c.get("claims");
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];
    let scanned = 0;
    let incomplete = false;

    // Commit search reads a log, not the review projection: only free text, `author:` and
    // `repo:` can be answered. A query carrying any other qualifier answers nothing
    // rather than quietly matching every commit (the defect this parser replaced).
    const answerable = query.clauses.every(
      (clause) =>
        clause.qualifier === "repo" || clause.qualifier === "author" || clause.qualifier === "sort",
    );
    if (!answerable) {
      return sendJson(c, { total_count: 0, incomplete_results: false, items: [] });
    }

    const authors = queryValues(query, "author");
    const wantedAuthors = authors.positive
      .map((value) => resolveLogin(value, claims.login)?.toLowerCase())
      .filter((value): value is string => value !== undefined);
    const unwantedAuthors = authors.negative
      .map((value) => resolveLogin(value, claims.login)?.toLowerCase())
      .filter((value): value is string => value !== undefined);
    const terms = query.terms.map((term) => term.toLowerCase());

    for (const key of deps.registry.keys()) {
      if (!repoAllowed(query, key)) continue;
      if (items.length >= MAX_RESULTS || scanned >= MAX_COMMITS) {
        incomplete = true;
        break;
      }

      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;

      // Walk from the default branch *commit*, which is what ListCommits takes; passing the
      // branch name is a look-alike that fails and would silently produce no results.
      let branchSha: string | undefined;
      try {
        const refs = await deps.enroute.listRefs(key);
        branchSha = refs.refs.find((ref) => ref.name === refs.defaultBranch)?.objectId;
      } catch {
        continue;
      }
      if (!branchSha) continue;

      let commits;
      try {
        commits = await deps.enroute.listCommits(key, branchSha, { limit: 100 });
      } catch {
        continue;
      }

      for (const commit of commits.commits) {
        scanned++;
        if (items.length >= MAX_RESULTS) {
          incomplete = true;
          break;
        }
        const haystack = `${commit.summary}\n${commit.body ?? ""}`;
        const lowerHaystack = haystack.toLowerCase();
        if (!terms.every((term) => lowerHaystack.includes(term))) continue;
        const author = commit.author.name.toLowerCase();
        if (unwantedAuthors.some((value) => author.includes(value))) continue;
        if (wantedAuthors.length > 0 && !wantedAuthors.some((value) => author.includes(value))) {
          continue;
        }

        items.push({
          sha: commit.id,
          node_id: nodeId("Commit", commit.id),
          url: apiUrl(deps, `/repos/${key}/commits/${commit.id}`),
          html_url: htmlUrl(deps, `/${key}/commit/${commit.id}`),
          commit: {
            message: haystack.trim(),
            author: {
              name: commit.author.name,
              email: commit.author.email,
              date: iso(commit.author.timestamp),
            },
            committer: {
              name: commit.committer.name,
              email: commit.committer.email,
              date: iso(commit.committer.timestamp),
            },
          },
          repository: {
            id: numericId(key),
            full_name: key,
            private: visibilityOf(meta) !== "public",
            visibility: visibilityOf(meta),
            html_url: htmlUrl(deps, `/${key}`),
          },
        });
      }
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: incomplete,
      items: paginate(items, page),
    });
  });

  api.get("/search/repositories", async (c) => {
    const claims = c.get("claims");
    const query = parseSearchQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];

    // With free-text terms, ask the index which repositories can match at all and skip
    // the rest. Qualifiers still decide; the index only narrows (0023). The JSONL test
    // double has no index, so it keeps scanning.
    const searchStore = deps.store as {
      search?: (input: { terms: string[]; kinds?: string[] }) => Promise<Array<{ id: string }>>;
    };
    const indexed =
      query.terms.length > 0 && searchStore.search
        ? new Set(
            (await searchStore.search({ terms: query.terms, kinds: ["repositories"] })).map(
              (hit) => hit.id,
            ),
          )
        : undefined;

    for (const key of deps.registry.keys()) {
      if (!repoAllowed(query, key)) continue;
      if (indexed && !indexed.has(key)) continue;

      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;

      const subject: SearchSubject = {
        kind: "repository",
        repo: key,
        // Repository search reads the name, the description and the topics. A README is
        // not in the projection (`RepositoryMeta` has none), so `in:readme` matches none.
        title: key,
        body: meta.description,
        topics: meta.topics ?? [],
        archived: meta.archived,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
      };
      if (!matchesSearchQuery(query, subject, { viewer: claims.login })) continue;
      items.push(await repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
    });
  });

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

    interface ThreadEntry {
      texts: string[];
      mentions: string[];
    }
    const addThread = (
      map: Map<string, ThreadEntry>,
      kind: "issue" | "pull",
      number: number,
      body: string,
      author: string,
    ) => {
      const key = `${kind}:${number}`;
      const entry = map.get(key) ?? { texts: [], mentions: [] };
      entry.texts.push(body);
      // A mention only counts when somebody else wrote it: your own words do not put
      // the subject on your status page.
      if (author.toLowerCase() !== viewer.toLowerCase()) {
        entry.mentions.push(...mentionedLogins(body));
      }
      map.set(key, entry);
    };
    const threadOf = (map: Map<string, ThreadEntry>, kind: "issue" | "pull", number: number) =>
      map.get(`${kind}:${number}`) ?? { texts: [], mentions: [] };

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
              addThread(threadMap, kind, Number(number), comment.text, comment.author);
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
            );
          }
          for (const comment of await repo.reviewComments.list()) {
            addThread(threadMap, "pull", comment.pullNumber, comment.body, comment.author.login);
          }
        }
      }

      const milestones = needsMilestones
        ? new Map((await repo.milestones.list()).map((item) => [item.number, item.title]))
        : new Map<number, string>();

      for (const issue of await loadSome(repo.issues, issueIds)) {
        const discussion = threadOf(threadMap, "issue", issue.number);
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
        const discussion = threadOf(threadMap, "pull", pull.number);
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

  api.get("/search/users", async (c) => {
    const raw = (c.req.query("q") ?? "").toLowerCase();
    const logins = new Set<string>();

    for (const key of deps.registry.keys()) {
      const meta = await deps.store.repositories.get(key);
      if (!meta || !canRead(await accessOf(c), key, meta)) continue;
      const repo = deps.store.repo(key);
      for (const issue of await repo.issues.list()) {
        logins.add(issue.author.login);
        for (const login of issue.assignees) logins.add(login);
      }
      for (const pull of await repo.pulls.list()) logins.add(pull.author.login);
    }

    const items = await Promise.all(
      [...logins]
        .filter((login) => login.toLowerCase().includes(raw))
        .sort()
        .map((login) => userJson(deps, login)),
    );
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
    });
  });

  // Topics are not modelled; the route exists so a client asking lists nothing instead
  // of failing. Code search is implemented above and must not be stubbed here.
  api.get("/search/topics", (c) =>
    sendJson(c, { total_count: 0, incomplete_results: false, items: [] }),
  );
}
