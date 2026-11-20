import type { Hono } from "hono";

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

interface Filters {
  text: string;
  repo?: string;
  state?: string;
  author?: string;
  label?: string;
  type?: "issue" | "pr";
  in?: "title" | "body";
}

function parseQuery(raw: string): Filters {
  const filters: Filters = { text: "" };
  const words: string[] = [];

  for (const part of raw.split(/\s+/)) {
    if (part === "") continue;
    const [qualifier, ...rest] = part.split(":");
    const value = rest.join(":");
    if (!value) {
      words.push(part);
      continue;
    }
    switch (qualifier) {
      case "repo":
        filters.repo = value;
        break;
      case "is":
      case "state":
        filters.state = value;
        break;
      case "author":
        filters.author = value;
        break;
      case "label":
        filters.label = value;
        break;
      case "type":
        filters.type = value === "pr" ? "pr" : "issue";
        break;
      case "in":
        filters.in = value === "body" ? "body" : "title";
        break;
      default:
        words.push(part);
    }
  }

  filters.text = words.join(" ").toLowerCase();
  return filters;
}

function matchesText(value: string, text: string): boolean {
  return text === "" || value.toLowerCase().includes(text);
}

function issueSearchJson(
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
    user: userJson(deps, issue.author.login),
    labels: issue.labels.map((name) => ({
      id: numericId(`label:${repo}:${name}`),
      name,
      color: "ededed",
      default: false,
      description: "",
    })),
    state: issue.state === "closed" ? "closed" : "open",
    locked: false,
    assignee: issue.assignees[0] ? userJson(deps, issue.assignees[0]) : null,
    assignees: issue.assignees.map((login) => userJson(deps, login)),
    milestone: null,
    comments: 0,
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
      const meta = metaFor(deps, key, repo, claims);
      if (!canRead(accessOf(c), key, meta)) continue;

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
          repository: repositoryJson(deps, meta, repo, claims),
          score: 1,
          text_matches: [
            {
              object_url: url,
              object_type: "FileContent",
              property: "content",
              fragment,
              matches: [{ text: text.slice(index, index + filters.text.length), indices: [index - offset, index - offset + filters.text.length] }],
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
    const filters = parseQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];
    let scanned = 0;
    let incomplete = false;

    for (const key of deps.registry.keys()) {
      if (filters.repo && key !== filters.repo) continue;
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
      const meta = metaFor(deps, key, repo, claims);
      if (!canRead(accessOf(c), key, meta)) continue;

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
        if (filters.text && !matchesText(haystack, filters.text)) continue;
        if (filters.author && !matchesText(commit.author.name, filters.author)) continue;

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
    const filters = parseQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];

    for (const key of deps.registry.keys()) {
      if (filters.repo && key !== filters.repo) continue;

      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = metaFor(deps, key, repo, claims);
      if (!canRead(accessOf(c), key, meta)) continue;
      if (
        filters.text &&
        !matchesText(key, filters.text) &&
        !matchesText(meta.description, filters.text)
      ) {
        continue;
      }
      items.push(repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
    });
  });

  api.get("/search/issues", (c) => {
    const claims = c.get("claims");
    const filters = parseQuery(c.req.query("q") ?? "");
    const items: Array<Record<string, unknown>> = [];

    for (const key of deps.registry.keys()) {
      if (filters.repo && key !== filters.repo) continue;
      const meta = deps.store.repositories.get(key);
      // A repository with no metadata is private; search must not disclose it.
      if (!meta || !canRead(accessOf(c), key, meta)) continue;

      const repo = deps.store.repo(key);
      if (filters.type !== "pr") {
        for (const issue of repo.issues.list()) {
          if (filters.state && filters.state !== "all" && issue.state !== filters.state) continue;
          if (filters.author && issue.author.login !== filters.author) continue;
          if (
            filters.label &&
            !issue.labels.some((name) => name.toLowerCase() === filters.label?.toLowerCase())
          ) {
            continue;
          }
          const haystack = filters.in === "body" ? issue.body : `${issue.title}\n${issue.body}`;
          if (!matchesText(haystack, filters.text)) continue;
          items.push(issueSearchJson(deps, key, issue));
        }
      }

      if (filters.type !== "issue") {
        for (const pull of repo.pulls.list()) {
          const state = pull.state === "merged" ? "merged" : pull.state;
          if (filters.state && filters.state !== "all" && state !== filters.state) continue;
          if (filters.author && pull.author.login !== filters.author) continue;
          const haystack = filters.in === "body" ? pull.body : `${pull.title}\n${pull.body}`;
          if (!matchesText(haystack, filters.text)) continue;
          items.push(
            issueSearchJson(
              deps,
              key,
              {
                number: pull.number,
                title: pull.title,
                body: pull.body,
                state: pull.state,
                author: pull.author,
                labels: [],
                assignees: [],
                createdAt: pull.createdAt,
                updatedAt: pull.updatedAt,
                ...(pull.closedAt ? { closedAt: pull.closedAt } : {}),
              },
              true,
            ),
          );
        }
      }
    }

    items.sort((left, right) => String(right.updated_at).localeCompare(String(left.updated_at)));
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
    });
  });

  api.get("/search/users", (c) => {
    const raw = (c.req.query("q") ?? "").toLowerCase();
    const logins = new Set<string>();

    for (const key of deps.registry.keys()) {
      const meta = deps.store.repositories.get(key);
      if (!meta || !canRead(accessOf(c), key, meta)) continue;
      const repo = deps.store.repo(key);
      for (const issue of repo.issues.list()) {
        logins.add(issue.author.login);
        for (const login of issue.assignees) logins.add(login);
      }
      for (const pull of repo.pulls.list()) logins.add(pull.author.login);
    }

    const items = [...logins]
      .filter((login) => login.toLowerCase().includes(raw))
      .sort()
      .map((login) => userJson(deps, login));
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
