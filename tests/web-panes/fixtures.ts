import { afterEach } from "bun:test";

import { rmSync } from "node:fs";

/**
 * The web tier against an API whose answers this test chooses, endpoint by endpoint.
 *
 * The point of these tests is "one endpoint answered 5xx, the others answered", so the
 * answers have to be picked per path. Going through the real API would put every failure
 * behind whatever the projection does as a whole — a stubbed issue list also breaks the
 * repository document that counts issues, and then the page legitimately fails.
 */

export const NOW = 1_700_000_000;

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export const REPO = {
  id: 1,
  name: "widgets",
  full_name: "acme/widgets",
  private: false,
  default_branch: "main",
  permissions: { admin: true, push: true, pull: true },
};

/** A PNG header and the start of its IHDR: a picture no decoder can read as text. */
export const IMAGE_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

/** Invalid UTF-8 with a NUL: what the file view used to draw as a pane of U+FFFD. */
export const BINARY_BYTES = Uint8Array.from([0xff, 0xfe, 0x00, 0x01]);

/** A tree entry names the file; the rail and the blob route both read it. */
export const FILE_TREE = {
  tree: [{ path: "logo.png", type: "blob", sha: "b".repeat(40) }],
  truncated: false,
};

/** Two of the ranges blame attributes to the text the fixture serves. */
export const BLAME_RANGES = {
  ranges: [
    {
      start_line: 1,
      end_line: 4,
      commit: {
        sha: "c0ffee1".padEnd(40, "0"),
        message: "use a closed reason union",
        author: { login: "anner", date: new Date(NOW * 1000).toISOString() },
      },
    },
    {
      start_line: 5,
      end_line: 8,
      commit: {
        sha: "9ab3f20".padEnd(40, "0"),
        message: "log the refusal, keep the bytes out",
        author: { login: "bjorn", date: new Date(NOW * 1000).toISOString() },
      },
    },
  ],
};

/** The second repository's issue: the cross-repository page reads it through the API (0112). */
export const OTHER_ISSUE = {
  number: 3,
  title: "Far away bug",
  state: "open",
  body: "It broke elsewhere.",
  user: { login: "anner" },
  labels: [],
  assignees: [],
  milestone: null,
  comments: 0,
  created_at: new Date(NOW * 1000).toISOString(),
  updated_at: new Date(NOW * 1000).toISOString(),
};

export const ISSUE = {
  number: 1,
  title: "A bug",
  state: "open",
  body: "It broke.",
  user: { login: "octocat" },
  labels: [],
  assignees: [],
  milestone: null,
  comments: 0,
  created_at: new Date(NOW * 1000).toISOString(),
  updated_at: new Date(NOW * 1000).toISOString(),
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/** The answers a web-panes fixture gives, endpoint by endpoint. */
export interface FixtureOptions {
  fail?: (path: string) => boolean;
  binary?: boolean;
  image?: boolean;
  text?: string;
  /** The repository's branches; one branch is the fixture's default. */
  branches?: string[];
  /** Serve the blame ranges the record pane renders. */
  blame?: boolean;
  /** The selected record's conversation, which the pane now reads and answers in place. */
  comments?: Array<{
    id: number;
    body: string;
    created_at: string;
    user: { login: string };
    /** The files a comment carries (0099), drawn under its words. */
    attachments?: Array<{
      id: number;
      name: string;
      size: number;
      content_type?: string;
      created_at?: string;
      uploader?: { login: string } | null;
    }>;
  }>;
  /** The bodies the pane posted as comments, and the files it attached to them (0099). */
  commentPosts?: string[];
  commentFiles?: string[];
  /** A status the comment POST answers with, for the refusal the pane must show. */
  commentPostFailure?: number;
  /** The pull's line comments, which the files page draws under their rows (0100). */
  reviewComments?: Array<{
    id: number;
    body: string;
    path: string;
    line?: number;
    side?: string;
    start_line?: number;
    in_reply_to_id?: number;
    resolved?: boolean;
    resolved_by?: { login: string } | null;
    created_at: string;
    user?: { login: string } | null;
  }>;
  /** The changed files the pull's pages read. */
  files?: Array<{
    filename: string;
    status: string;
    additions: number;
    deletions: number;
    patch?: string;
  }>;
  /** The repository's label and assignee sets, which the pane's pickers submit whole. */
  labels?: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  /** The selected issue's own schedule fields, which the facts rail reads (0094). */
  issue?: Record<string, unknown>;
  /** The whole list a view projects; overrides `issue` when it is served. */
  issues?: Array<Record<string, unknown>>;
  /** The repository's boards, and the one board a `?view=board` reads. */
  projects?: Array<Record<string, unknown>>;
  board?: Record<string, unknown>;
  /** The selected record's direct subtasks, which the pane counts (0093, 0110). */
  subtasks?: Array<{
    number: number;
    repository: string;
    repository_url: string;
    title: string;
    state: string;
    priority: string | null;
    due_on: string | null;
    html_url: string;
  }>;
  /** The bodies the record's facts pickers patched, in order. */
  issuePatches?: Array<Record<string, unknown>>;
  /** The references the API recorded for the selected record (0071). */
  linked?: Array<{
    repository: string;
    number: number;
    kind: "issue" | "pull" | null;
    title: string | null;
    state: string | null;
    draft?: boolean;
  }>;
  /** What the selected issue waits for and what waits for it (0082, 0110). */
  dependencies?: {
    blocked_by: Array<{
      number: number;
      repository: string;
      repository_url: string;
      title: string;
      state: string;
      html_url: string;
    }>;
    blocking: Array<{
      number: number;
      repository: string;
      repository_url: string;
      title: string;
      state: string;
      html_url: string;
    }>;
  };
  /** What the dependency forms posted, and the URLs a remove named (0082, 0110). */
  dependencyPosts?: Array<Record<string, unknown>>;
  dependencyRemovals?: string[];
  /** What the notification preferences endpoint answers, and what it is sent. */
  notificationPrefs?: { email: boolean; events: Record<string, boolean> };
  prefsPuts?: Array<Record<string, unknown>>;
  /** The person a profile is asked for; the store supplies their open work. */
  user?: { login: string; name?: string };
  /** The default branch's head commit, and the checks it carries. */
  head?: { sha: string; commit: { message: string; author: { name: string; date: string } } };
  checkRuns?: Array<{ status: string; conclusion: string | null }>;
  statuses?: string[];
  /** Fields merged into the repository document, for the head's toggles. */
  repo?: Record<string, unknown>;
  /** The repository's collaborator grants (0077). */
  collaborators?: Array<{ login: string; role_name?: string }>;
  /** Grant and revoke requests the settings forms made, in order. */
  collaboratorWrites?: Array<{ method: string; login: string; permission?: string }>;
  /** The pull request list and the selected record's pane (0076). */
  pulls?: Array<Record<string, unknown>>;
  pull?: Record<string, unknown>;
  pullReviews?: Array<Record<string, unknown>>;
  /** The pull's line comments, which the thread draws — a suggestion among them (0103). */
  pullComments?: Array<Record<string, unknown>>;
  /** The comment ids whose suggestion the console applied, in order (0103). */
  suggestionApplies?: string[];
  /** A status the apply POST answers with, for the refusal the pane must show. */
  suggestionApplyFailure?: number;
  /** A `/user/repos` answer that can name a repository the store does not hold. */
  userRepos?: Array<{
    full_name: string;
    private: boolean;
    archived?: boolean;
    description?: string;
    permissions?: { push: boolean };
  }>;
  /** The second repository's list and record, which the cross-repository page reads (0112). */
  otherIssues?: Array<Record<string, unknown>>;
  otherIssue?: Record<string, unknown>;
  /** A `/user/starred` answer: the repositories the signed-in person starred. */
  starred?: Array<{
    full_name: string;
    private: boolean;
    description?: string;
    visibility?: string;
  }>;
}
