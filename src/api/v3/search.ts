import type { Hono } from "hono";

import {
  compareSubjects,
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  resolveLogin,
  type SearchQuery,
  type SearchSubject,
} from "../../lib/search-query";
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
            private: meta.private,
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
    const matched: Array<{ item: Record<string, unknown>; subject: SearchSubject }> = [];

    for (const key of deps.registry.keys()) {
      if (!repoAllowed(query, key)) continue;
      const meta = await deps.store.repositories.get(key);
      // A repository with no metadata is private; search must not disclose it.
      if (!meta || !canRead(await accessOf(c), key, meta)) continue;

      const repo = deps.store.repo(key);
      const comments = await repo.comments.list();
      const milestones = new Map(
        (await repo.milestones.list()).map((item) => [item.number, item.title]),
      );

      const reviewComments = new Map<number, Array<{ body: string; login: string }>>();
      for (const comment of await repo.reviewComments.list()) {
        const bodies = reviewComments.get(comment.pullNumber) ?? [];
        bodies.push({ body: comment.body, login: comment.author.login });
        reviewComments.set(comment.pullNumber, bodies);
      }

      // A mention only counts when somebody else wrote it: your own words do not put
      // the subject on your status page.
      const thread = (subjectType: "issue" | "pull", number: number) => {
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
        // Review comments are comments on the pull request too, and `mentions:` has to
        // find a person named in one or `gh status` stays blind to review threads.
        if (subjectType === "pull") {
          for (const comment of reviewComments.get(number) ?? [])
            record(comment.body, comment.login);
        }
        return { texts, mentions };
      };

      for (const issue of await repo.issues.list()) {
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
          item: await issueSearchJson(deps, key, issue, false, texts.length),
          subject,
        });
      }

      const reviewedBy = new Map<number, string[]>();
      for (const review of await repo.reviews.list()) {
        const logins = reviewedBy.get(review.pullNumber) ?? [];
        logins.push(review.author.login);
        reviewedBy.set(review.pullNumber, logins);
      }

      for (const pull of await repo.pulls.list()) {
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
          item: await issueSearchJson(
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
          subject,
        });
      }
    }

    matched.sort((left, right) => compareSubjects(query, left.subject, right.subject));
    const items = matched.map((entry) => entry.item);
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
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
