import type { Hono } from "hono";

import {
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

export function registerSearchRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
      if (!canRead(claims, key, meta)) continue;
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
      if (!meta || !canRead(claims, key, meta)) continue;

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
      if (!meta || !canRead(c.get("claims"), key, meta)) continue;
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

  api.get("/search/code", (c) =>
    sendJson(c, { total_count: 0, incomplete_results: false, items: [] }),
  );
  api.get("/search/topics", (c) =>
    sendJson(c, { total_count: 0, incomplete_results: false, items: [] }),
  );
}
