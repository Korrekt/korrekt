import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";
import type { RepositoryMeta } from "../src/store/types";
import { createWeb, type WebDeps } from "../src/web/index";

/**
 * The web tier against an API whose answers this test chooses, endpoint by endpoint.
 *
 * The point of these tests is "one endpoint answered 5xx, the others answered", so the
 * answers have to be picked per path. Going through the real API would put every failure
 * behind whatever the projection does as a whole — a stubbed issue list also breaks the
 * repository document that counts issues, and then the page legitimately fails.
 */

const NOW = 1_700_000_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const REPO = {
  id: 1,
  name: "widgets",
  full_name: "acme/widgets",
  private: false,
  default_branch: "main",
  permissions: { admin: true, push: true, pull: true },
};

/** A PNG header and the start of its IHDR: a picture no decoder can read as text. */
const IMAGE_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

/** Invalid UTF-8 with a NUL: what the file view used to draw as a pane of U+FFFD. */
const BINARY_BYTES = Uint8Array.from([0xff, 0xfe, 0x00, 0x01]);

/** A tree entry names the file; the rail and the blob route both read it. */
const FILE_TREE = {
  tree: [{ path: "logo.png", type: "blob", sha: "b".repeat(40) }],
  truncated: false,
};

/** Two of the ranges blame attributes to the text the fixture serves. */
const BLAME_RANGES = {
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

const ISSUE = {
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function fixture(
  options: {
    fail?: (path: string) => boolean;
    binary?: boolean;
    image?: boolean;
    text?: string;
    /** The repository's branches; one branch is the fixture's default. */
    branches?: string[];
    /** Serve the blame ranges the record pane renders. */
    blame?: boolean;
    /** The selected record's conversation, which the pane now reads and answers in place. */
    comments?: Array<{ id: number; body: string; created_at: string; user: { login: string } }>;
    /** The repository's label and assignee sets, which the pane's pickers submit whole. */
    labels?: Array<{ name: string; color: string }>;
    assignees?: Array<{ login: string }>;
    /** The references the API recorded for the selected record (0071). */
    linked?: Array<{
      repository: string;
      number: number;
      kind: "issue" | "pull" | null;
      title: string | null;
      state: string | null;
    }>;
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
    /** A `/user/repos` answer that can name a repository the store does not hold. */
    userRepos?: Array<{
      full_name: string;
      private: boolean;
      archived?: boolean;
      description?: string;
      permissions?: { push: boolean };
    }>;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-panes-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  const meta: RepositoryMeta = {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "",
    homepage: "",
    topics: [],
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  store.repositories.put(meta, 0);

  const now = () => NOW;
  /** The Git backend is not what these tests read: the console's data is the projection. */
  const enroute = {} as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now,
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const api = {
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      if (options.fail?.(url.pathname)) {
        return jsonResponse({ message: "the projection could not be read" }, 500);
      }
      if (url.pathname === "/repos/acme/widgets") return jsonResponse({ ...REPO, ...options.repo });
      if (
        (options.binary || options.image) &&
        url.pathname === "/repos/acme/widgets/contents/logo.png"
      ) {
        return jsonResponse({
          type: "file",
          path: "logo.png",
          sha: "b".repeat(40),
          content: (options.image ? IMAGE_BYTES : BINARY_BYTES).toBase64(),
        });
      }
      // The console walks the ref's tree before it reads the blob, so the rail and the
      // route agree on what the path is. Only the one path this fixture carries is listed.
      if (
        (options.binary || options.image) &&
        url.pathname === "/repos/acme/widgets/git/trees/main"
      ) {
        return jsonResponse(FILE_TREE);
      }
      if (options.text !== undefined && url.pathname === "/repos/acme/widgets/git/trees/main") {
        return jsonResponse({
          tree: [{ path: "src", type: "tree", sha: "s".repeat(40) }],
          truncated: false,
        });
      }
      if (
        options.text !== undefined &&
        url.pathname === `/repos/acme/widgets/git/trees/${"s".repeat(40)}`
      ) {
        return jsonResponse({
          tree: [{ path: "index.ts", type: "blob", sha: "c".repeat(40) }],
          truncated: false,
        });
      }
      if (
        options.text !== undefined &&
        url.pathname === "/repos/acme/widgets/contents/src/index.ts"
      ) {
        return jsonResponse({
          type: "file",
          path: "src/index.ts",
          sha: "c".repeat(40),
          content: new TextEncoder().encode(options.text).toBase64(),
        });
      }
      if (url.pathname === "/repos/acme/widgets/tags") return jsonResponse([]);
      if (url.pathname === "/repos/acme/widgets/contributors") return jsonResponse([]);
      if (url.pathname === "/repos/acme/widgets/releases") return jsonResponse([]);
      if (options.head) {
        const sha = options.head.sha;
        if (url.pathname === `/repos/acme/widgets/commits/${sha}/check-runs`) {
          return jsonResponse({ check_runs: options.checkRuns ?? [] });
        }
        if (url.pathname === `/repos/acme/widgets/commits/${sha}/statuses`) {
          return jsonResponse(
            (options.statuses ?? []).map((state) => ({ context: "ci", state, description: state })),
          );
        }
      }
      if (url.pathname === "/repos/acme/widgets/commits") {
        return jsonResponse(options.head ? [options.head] : []);
      }
      if (url.pathname === "/users/octocat") {
        return jsonResponse(options.user ?? { login: "octocat" });
      }
      if (url.pathname === "/users/octocat/repos") return jsonResponse([]);
      if (url.pathname === "/repos/acme/widgets/branches") {
        return jsonResponse(
          (options.branches ?? ["main"]).map((name) => ({
            name,
            commit: { sha: "e".repeat(40) },
          })),
        );
      }
      if (options.blame && url.pathname === "/repos/acme/widgets/blame/main/src/index.ts") {
        return jsonResponse(BLAME_RANGES);
      }
      if (options.pull) {
        const number = (options.pull as { number: number }).number;
        if (url.pathname === `/repos/acme/widgets/pulls/${number}`) {
          return jsonResponse(options.pull);
        }
        if (url.pathname === `/repos/acme/widgets/pulls/${number}/reviews`) {
          return jsonResponse(options.pullReviews ?? []);
        }
        if (url.pathname === `/repos/acme/widgets/pulls/${number}/comments`) {
          return jsonResponse([]);
        }
        if (url.pathname === `/repos/acme/widgets/pulls/${number}/merge`) {
          return jsonResponse({
            mergeable: false,
            mergeable_state: "blocked",
            message: "Changes requested by @bjorn; merging waits for their approval or a dismissal",
            requirements: [],
            review_decision: "CHANGES_REQUESTED",
          });
        }
        if (url.pathname === `/repos/acme/widgets/pulls/${number}/requirements`) {
          return jsonResponse({
            configured: false,
            satisfied: true,
            message: "Ready to merge",
            floor: 0,
            requirements: [],
            changed_paths: [],
          });
        }
      }
      if (url.pathname === "/repos/acme/widgets/collaborators") {
        return jsonResponse(options.collaborators ?? []);
      }
      const collaborator = /^\/repos\/acme\/widgets\/collaborators\/(.+)$/.exec(url.pathname);
      if (collaborator) {
        const login = decodeURIComponent(collaborator[1] as string);
        if (request.method === "PUT") {
          const body = (await request.json()) as { permission?: string };
          options.collaboratorWrites?.push({ method: "PUT", login, permission: body.permission });
          return jsonResponse({}, 201);
        }
        if (request.method === "DELETE") {
          options.collaboratorWrites?.push({ method: "DELETE", login });
          return new Response(null, { status: 204 });
        }
      }
      if (url.pathname === "/repos/acme/widgets/pulls") return jsonResponse(options.pulls ?? []);
      if (url.pathname === "/repos/acme/widgets/issues") return jsonResponse([ISSUE]);
      if (url.pathname === "/repos/acme/widgets/issues/1/comments" && request.method === "GET") {
        return jsonResponse(options.comments ?? []);
      }
      if (url.pathname === "/repos/acme/widgets/issues/1") return jsonResponse(ISSUE);
      if (url.pathname === "/repos/acme/widgets/issues/1/links") {
        return jsonResponse(options.linked ?? []);
      }
      if (url.pathname === "/repos/acme/widgets/labels") return jsonResponse(options.labels ?? []);
      if (url.pathname === "/repos/acme/widgets/assignees") {
        return jsonResponse(options.assignees ?? []);
      }
      if (url.pathname === "/user/notification-preferences") {
        if (request.method === "PUT") {
          const body = (await request.json()) as Record<string, unknown>;
          options.prefsPuts?.push(body);
        }
        return jsonResponse({
          email_available: true,
          email: options.notificationPrefs?.email ?? false,
          events: options.notificationPrefs?.events ?? {},
          address: "octocat@example.com",
        });
      }
      if (url.pathname === "/repositories") return jsonResponse([]);
      if (url.pathname === "/user/repos") return jsonResponse(options.userRepos ?? []);
      return jsonResponse({ message: "Not Found" }, 404);
    },
  } as unknown as WebDeps["api"];

  const web = createWeb({
    api,
    deps,
    session,
    sessionSecret: "session-secret",
    tokenSecret: "test-secret",
    publicUrl: "http://github.localhost",
    now,
  });

  async function signedIn(): Promise<string> {
    const token = await session.issue(
      { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"] },
      NOW,
    );
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  }

  return { web, store, signedIn };
}

describe("a console pane fails on its own", () => {
  test("a failed records read leaves the rail, the list's state and the record pane", async () => {
    const { web, signedIn } = fixture({
      // The list endpoint answers 500; the record endpoint answers correctly.
      fail: (path) => path === "/repos/acme/widgets/issues",
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=1", {
      headers: { cookie },
    });
    // The 5xx is caught at the routed read: it does not become the page's status, and it
    // never reaches `web.onError`.
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).not.toMatch(/<h1[^>]*>\s*(?:<span>)?500(?:<\/span>)?\s*<\/h1>/);

    // The frame survives, and the pane that could be read still says what it knows.
    expect(page).toContain('class="console-rail"');
    expect(page).toContain('class="console-side"');
    expect(page).toContain('class="console-foot"');
    expect(page).toContain("It broke.");

    // The list and the rail name the failure in their own panes, not as "nothing here".
    expect(page).toContain("The records could not be read.");
    expect(page).toContain("The filters could not be counted.");
    expect(page).not.toContain("No issues match this view.");

    // The API's own sentence is carried, not replaced by a guess at one.
    expect(page).toContain("the projection could not be read");

    // A retry re-requests the address that failed, filters and selection included.
    expect(page).toContain('href="/acme/widgets/issues?selected=1"');

    // The status bar reports the unknown as unknown rather than as zero.
    expect(page).toContain("the counts could not be read");
  });

  test("the record pane carries the conversation, not a link to it", async () => {
    const { web, signedIn } = fixture({
      comments: [
        {
          id: 7,
          body: "Reproduced on 0.4.1.",
          created_at: new Date(NOW * 1000).toISOString(),
          user: { login: "bjorn" },
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The record and its replies are one thread, in the pane: opening the record's own
    // page must not be the only way to read what was said about it.
    expect(page).toContain('class="con__thread"');
    expect(page).toContain("It broke.");
    expect(page).toContain("Reproduced on 0.4.1.");
    expect(page).toContain('class="con__comment"');

    // And the reply is a form in the same pane, naming the address it returns to.
    expect(page).toContain('class="con__reply"');
    expect(page).toContain('action="/acme/widgets/issues/1/comments"');
    expect(page).toContain('name="next" value="/acme/widgets/issues?selected=1"');
    // Markdown is written here, so the editor the record's own page uses is the one here.
    expect(page).toContain("data-markdown-editor");
  });

  test("the Linked fact draws what the text referenced, and only what it can name", async () => {
    const { web, signedIn } = fixture({
      linked: [
        {
          repository: "acme/widgets",
          number: 2,
          kind: "pull",
          title: "Warn when a hook signature fails to verify",
          state: "open",
        },
        {
          repository: "other/repo",
          number: 9,
          kind: null,
          title: null,
          state: null,
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The mock's row: a number, and the title the pane could read (0071).
    expect(page).toContain("<dt>Linked</dt>");
    expect(page).toContain('href="/acme/widgets/pulls?selected=2"');
    expect(page).toContain("Warn when a hook signature fails to verify");
    // Another repository's record was never read here, so it is named, not described.
    expect(page).toContain("other/repo#9");
    expect(page).not.toContain('href="other/repo#9"');
  });

  test("a console row keeps the title's room at a narrow width", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The bar's copy of the repository is the first thing a phone width drops: the
    // masthead's scope and the heading already name it, and the actions need the room.
    expect(page).toContain('class="muted console-bar__repo"');

    // The footer's slice and repository are one element, so one rule can drop them
    // together and keep the selection and `Load more`.
    expect(page).toContain('class="console-foot__extra"');
    const extra = page.slice(page.indexOf('class="console-foot__extra"'));
    expect(extra).toContain("Showing");
    expect(extra).toContain("acme/widgets");

    // The author and age are the byline; the comment count is not, because it stays
    // when the byline goes.
    const row = page.slice(
      page.indexOf('class="crow"'),
      page.indexOf("</a>", page.indexOf('class="crow"')),
    );
    expect(row).toContain('class="crow-meta"');
    expect(row).toContain('class="crow-byline"');
    expect(row.indexOf('class="crow-byline"')).toBeGreaterThan(row.indexOf('class="crow-meta"'));
    expect(row.slice(row.indexOf('class="crow-byline"'))).toContain("octocat");
  });

  test("a failed references read leaves the record and its conversation readable", async () => {
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues/1/links",
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain("It broke.");
    expect(page).toContain("The references could not be read");
  });

  test("a reply from the pane comes back to the pane", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues/1/comments", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        body: "A reply",
        next: "/acme/widgets/issues?selected=1&limit=20",
      }).toString(),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/issues?selected=1&limit=20");
  });

  test("the pane edits the complete label and assignee sets, and comes back to itself", async () => {
    const { web, signedIn } = fixture({
      labels: [
        { name: "bug", color: "d73a4a" },
        { name: "ui", color: "0d74ce" },
      ],
      assignees: [{ login: "octocat" }],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // Both pickers are facts rows: the summary sits beside the value it edits, and the
    // boxes submit the whole set, exactly as the record's own facts rail did.
    expect(page).toContain('class="facts-picker"');
    expect(page).toContain('action="/acme/widgets/issues/1/labels"');
    expect(page).toContain('action="/acme/widgets/issues/1/assignees"');
    expect(page).toContain('name="labels" value="bug"');
    expect(page).toContain('name="assignees" value="octocat"');
    expect(page).toContain('name="next" value="/acme/widgets/issues?selected=1"');
    // The state form is still the pane's own, and returns there too.
    expect(page).toContain('action="/acme/widgets/issues/1/state"');

    const labels = await web.request("/acme/widgets/issues/1/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        labels: "bug",
        next: "/acme/widgets/issues?selected=1&state=closed",
      }).toString(),
    });
    expect(labels.status).toBe(303);
    expect(labels.headers.get("location")).toBe("/acme/widgets/issues?selected=1&state=closed");

    const assignees = await web.request("/acme/widgets/issues/1/assignees", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        assignees: "octocat",
        next: "/acme/widgets/issues?selected=1",
      }).toString(),
    });
    expect(assignees.status).toBe(303);
    expect(assignees.headers.get("location")).toBe("/acme/widgets/issues?selected=1");
  });

  test("a form field cannot send the browser to another host", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const forHost = async (next: string) => {
      const response = await web.request("/acme/widgets/issues/1/comments", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ body: "A reply", next }).toString(),
      });
      return response.headers.get("location");
    };

    // A form field is not a redirect policy: an absolute URL or a scheme-relative path in
    // `next` would be an open redirect, so both fall back to the record in the console —
    // the one rendering of it, not the route that redirects there.
    expect(await forHost("https://evil.example/x")).toBe("/acme/widgets/issues?selected=1");
    expect(await forHost("//evil.example/y")).toBe("/acme/widgets/issues?selected=1");
  });

  test("a binary file is refused, not offered as an editor", async () => {
    const { web, signedIn } = fixture({ binary: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/edit/main/logo.png", {
      headers: { cookie },
    });
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("not text");
  });

  test("the selected row is the record, so the page does not read it twice", async () => {
    // The detail endpoint fails, and the page is unaffected: the row the list returned is
    // the same document, body included. A second read would only cost the store more.
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues/1",
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=1", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("It broke.");
    expect(page).not.toContain("The record could not be read.");
  });

  test("a record the list does not carry is read alone, and its failure stays in the pane", async () => {
    // The list answered, so its row is the record; asking for a number it did not return
    // is the case that needs its own read — and that is the read that fails here.
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues/2",
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=2", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain("The record could not be read.");
    // The list was read, so it is still a list — a row, not a state box.
    expect(page).toContain('class="crow"');
    expect(page).not.toContain("The records could not be read.");
    expect(page).not.toContain("The filters could not be counted.");
    // The status bar still counts, because the list was read.
    expect(page).toContain("Showing 1 of 1 open issues");
  });
});

describe("a blob is shown for what it is", () => {
  test("a binary blob is named binary, offered as a download, and never decoded", async () => {
    const { web, signedIn } = fixture({ binary: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/logo.png", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The pane says what it is, how big it is, and where to get it — not "here is code".
    expect(page).toContain("Binary file");
    expect(page).toContain("4 bytes");
    expect(page).toContain('href="/acme/widgets/raw/main/logo.png"');
    expect(page).toContain('download=""');
    expect(page).not.toContain("code__line");
    expect(page).not.toContain("\uFFFD");
    // There are no lines to find, so the pane offers no find field.
    expect(page).not.toContain("data-find-in-file");

    // The frame, the rail and the file's facts survive; blame does not, because a blob
    // with no lines has no last commit per line.
    expect(page).toContain('class="console-rail"');
    expect(page).toContain('class="console-side"');
    expect(page).toContain(">File</h2>");
    expect(page).not.toContain("Last touched");
    expect(page).not.toContain("/acme/widgets/blame/main/logo.png");
  });

  test("an image blob is previewed from the raw URL, not decoded", async () => {
    const { web, signedIn } = fixture({ image: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/logo.png", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain('<img src="/acme/widgets/raw/main/logo.png"');
    expect(page).toContain("image/png");
    expect(page).toContain("download");
    expect(page).not.toContain("\uFFFD");
    expect(page).not.toContain("code__line");
  });

  test("a text blob is still rendered as code", async () => {
    const { web, signedIn } = fixture({ text: "export const one = 1;\n" });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain('class="console-list code"');
    expect(page).toContain('class="code__line"');
    // The text rendering keeps its own facts line, unchanged by the binary work.
    expect(page).toContain("<strong>2</strong> lines · 22 bytes");
    expect(page).not.toContain("Binary file");
  });
});

describe("the file rail and the record pane", () => {
  /** Eight lines, so the fixture's two blame ranges are ranges and not single lines. */
  const TEXT = Array.from({ length: 8 }, (_, index) => `const line${index + 1} = ${index};`).join(
    "\n",
  );

  test("the rail names the other branches at the same path", async () => {
    const { web, signedIn } = fixture({
      text: TEXT,
      branches: ["main", "a1", "a2", "a3", "a4", "a5", "a6", "next", "topic/docs", "zzz"],
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The group is the tree's sibling, and it starts from the branch being read.
    const group = page.slice(page.indexOf('rail-title">Branches'));
    expect(group).toContain("Branches");
    // The current branch is the page, and it is the same file, not the repository root.
    expect(group).toContain(
      'class="rail-link" href="/acme/widgets/blob/main/src/index.ts" aria-current="page"',
    );
    // Another branch carries the path the reader is looking at.
    expect(group).toContain('href="/acme/widgets/blob/next/src/index.ts"');
    // A branch named with a slash is one ref, not one more path segment.
    expect(group).toContain('href="/acme/widgets/blob/topic/docs/src/index.ts"');
    // Sorted by name: the current branch first, then the rest.
    const main = page.indexOf('href="/acme/widgets/blob/main/src/index.ts"');
    const next = page.indexOf('href="/acme/widgets/blob/next/src/index.ts"');
    const topic = page.indexOf('href="/acme/widgets/blob/topic/docs/src/index.ts"');
    expect(main).toBeGreaterThan(-1);
    expect(main).toBeLessThan(next);
    expect(next).toBeLessThan(topic);
    // The list stops at eight others and hands the rest to the full list.
    expect(page).not.toContain('href="/acme/widgets/blob/zzz/src/index.ts"');
    expect(page).toContain('href="/acme/widgets/branches"');
    expect(page).toContain("All branches");
  });

  test("a repository with one branch grows no branch group", async () => {
    const { web, signedIn } = fixture({ text: TEXT });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The tree is the rail's only section: no branch heading, and nothing to switch to.
    const rail = page.slice(
      page.indexOf('class="console-rail"'),
      page.indexOf('class="console-main'),
    );
    expect(rail).toContain(">Tree<");
    expect(rail).not.toMatch(/rail-title">Branches/);
    expect(rail).not.toContain('href="/acme/widgets/branches"');
  });

  test("the record pane names the blame ranges and links each commit", async () => {
    const { web, signedIn } = fixture({ text: TEXT, blame: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The ranges, the abbreviation and who owns them, as the pane draws them.
    expect(page).toContain("lines 1–4");
    expect(page).toContain("lines 5–8");
    expect(page).toContain("c0ffee1");
    expect(page).toContain("anner");
    expect(page).toContain("bjorn");
    // The sha is the way to the commit; the head is the way to the full blame.
    expect(page).toContain('href="/acme/widgets/commit/c0ffee1000000000000000000000000000000000"');
    expect(page).toContain('href="/acme/widgets/blame/main/src/index.ts"');
    expect(page).toContain(">Full blame<");
  });
});

describe("the scope picker", () => {
  test("the pill beside the logo is a menu, and it lists where you are", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // It drew a chevron while being a plain link — a control promising a menu it did not
    // have. It is a menu now.
    expect(page).toContain('class="menu scope"');
    expect(page).not.toContain('<a class="context"');
    expect(page).toContain("All repositories");
    // The place being rendered is the one marked, and marked twice: the ink rule down the
    // left edge, and a check that survives a narrow panel.
    expect(page).toMatch(/<a class="menu__item" href="\/acme\/widgets" aria-current="page"/);
    expect(page).toContain("Current scope");
  });

  test("a repository the caller cannot read is not offered", async () => {
    const { web, store, signedIn } = fixture();
    await store.repositories.put(
      {
        id: "secret/widgets",
        key: "secret/widgets",
        description: "",
        private: true,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW + 1000,
        createdBy: { sub: "user-2", login: "someone" },
        version: 1,
      },
      0,
    );
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    // Newer than the page's own repository, so it would be first if access were ignored.
    expect(page).not.toContain("secret/widgets");
    expect(page).toContain("acme/widgets");
  });
});

describe("the header's unread dot", () => {
  test("it appears only when the viewer has unread threads", async () => {
    const { web, store, signedIn } = fixture();
    const cookie = await signedIn();

    const quiet = await (await web.request("/", { headers: { cookie } })).text();
    expect(quiet).toContain('href="/notifications"');
    expect(quiet).not.toContain("icon-btn__dot");

    // Someone else's unread thread is not the viewer's.
    await store.notifications.put(
      {
        id: "thread-other",
        login: "someone-else",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: true,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );
    const before = await (await web.request("/", { headers: { cookie } })).text();
    expect(before).not.toContain("icon-btn__dot");

    await store.notifications.put(
      {
        id: "thread-1",
        login: "octocat",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: true,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );
    const loud = await (await web.request("/", { headers: { cookie } })).text();
    expect(loud).toContain('class="icon-btn__dot"');
    // The dot is a colour, so the link's name carries the fact too.
    expect(loud).toContain('aria-label="Notifications, unread"');

    // A read thread clears it.
    await store.notifications.put(
      {
        id: "thread-1",
        login: "octocat",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: false,
        updatedAt: NOW,
        version: 2,
      },
      1,
    );
    const read = await (await web.request("/", { headers: { cookie } })).text();
    expect(read).not.toContain("icon-btn__dot");
  });

  test("an anonymous header has no dot and makes no notification read", async () => {
    const { web, store } = fixture();
    await store.notifications.put(
      {
        id: "thread-1",
        login: "octocat",
        repo: "acme/widgets",
        subjectType: "issue",
        subjectNumber: 1,
        reason: "mention",
        title: "A bug",
        url: "/acme/widgets/issues/1",
        unread: true,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );
    // A read that throws proves it is not attempted for a visitor: if it were, the page
    // would still have to render, and a failing header must never be the reason it cannot.
    store.notifications.list = async () => {
      throw new Error("the notification projection is unreadable");
    };

    const response = await web.request("/");
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("icon-btn__dot");
  });

  test("a failed notification read is a header without a dot, not a failed page", async () => {
    const { web, store, signedIn } = fixture();
    const cookie = await signedIn();
    store.notifications.list = async () => {
      throw new Error("the notification projection is unreadable");
    };

    const response = await web.request("/", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("icon-btn__dot");
  });
});

describe("the upload zone and the editor's default message", () => {
  test("the upload page is a drop zone in front of the native input it submits", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/upload/main/src", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The zone is the picker; the input is still the control that carries the files.
    expect(page).toContain('class="upload__zone"');
    expect(page).toContain("data-upload-zone");
    expect(page).toContain('for="upload-files"');
    expect(page).toContain('type="file"');
    expect(page).toContain('name="files"');
    expect(page).toContain("multiple");
    // The limit is stated where the choice is made, and the script reads the same number.
    expect(page).toContain("up to 32 MiB");
    expect(page).toContain('data-upload-limit="33554432"');
    // The list and the count are announcements, not a second form field.
    expect(page).toContain("data-upload-list");
    expect(page).toContain('aria-live="polite"');
    expect(page).toContain("/assets/console.js?v=");
  });

  test("the console script is served as a versioned asset", async () => {
    const { web } = fixture();
    const response = await web.request("/assets/console.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/javascript");
    const script = await response.text();
    // The hooks the markup carries, plus the editor rule that turns a rename into words.
    expect(script).toContain("data-upload-input");
    expect(script).toContain("data-upload-alert");
    expect(script).toContain("data-rename-from");
    expect(script).toContain("data-find-input");
    expect(script).toContain("data-find-count");
    expect(script).not.toContain("fetch(");
  });

  test("the editor names the path it was opened for, and the message is that default", async () => {
    const { web, signedIn } = fixture({ text: "export const one = 1;\n" });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/edit/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('data-rename-from="src/index.ts"');
    expect(page).toContain('value="Update src/index.ts"');
  });

  test("a new file has no old name, so it carries no rename hook", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/new/main/src/other.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("data-rename-from");
  });
});

describe("the palette and the pane offer what the page already holds", () => {
  test("an issues console offers its rows as an Issues group", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=1", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The group is the page's own rows, in the palette's item shape, waiting for the
    // script to move it into the panel. It never carries a link the list does not.
    const start = page.indexOf('data-palette-records="true"');
    expect(start).toBeGreaterThan(-1);
    const group = page.slice(start, page.indexOf("</div>", start));
    expect(group).toContain('<p class="palette__group-title">Issues</p>');
    expect(group).toContain("data-palette-item");
    expect(group).toContain('data-label="#1 A bug open"');
    expect(group).toContain('href="/acme/widgets/issues?selected=1"');
    expect(group).toContain('class="hint">open</span>');

    // Filtering is the palette's one item list, so the records hide and show with the
    // static places and commands rather than through a second filter.
    expect(page).toContain('querySelectorAll("[data-palette-item]")');
    expect(page).toContain('querySelector("[data-palette-records]")');
  });

  test("a page with no rows draws no records group", async () => {
    // The list read failed, so the page holds no row to offer.
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues",
    });
    const cookie = await signedIn();

    const failed = await web.request("/acme/widgets/issues", { headers: { cookie } });
    expect(failed.status).toBe(200);
    expect(await failed.text()).not.toContain('data-palette-records="true"');

    // A page that never had records has no group either, so the heading is never empty.
    const home = await web.request("/", { headers: { cookie } });
    expect(home.status).toBe(200);
    expect(await home.text()).not.toContain('data-palette-records="true"');
  });

  test("a blob carries the find hooks; a directory has no lines to find", async () => {
    const { web, signedIn } = fixture({ text: "const one = 1;\nconst two = 2;\n" });
    const cookie = await signedIn();

    const blob = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(blob.status).toBe(200);
    const code = await blob.text();
    expect(code).toContain('data-find-in-file="true" hidden=""');
    expect(code).toContain("data-find-input");
    expect(code).toContain("data-find-count");
    expect(code).toContain('placeholder="Find in file"');
    // The script is the enhancement, not the renderer: the lines are server-drawn.
    expect(code).toContain('class="code__line"');

    const dir = await web.request("/acme/widgets/tree/main/src", { headers: { cookie } });
    expect(dir.status).toBe(200);
    const listing = await dir.text();
    expect(listing).toContain('class="console-tabs"');
    expect(listing).not.toContain("data-find-in-file");
  });
});

describe("settings and creation forms only offer what exists", () => {
  test("the per-reason boxes follow the stored state, and are disabled while email is off", async () => {
    const { web, signedIn } = fixture({ notificationPrefs: { email: false, events: {} } });
    const cookie = await signedIn();

    const page = await (
      await web.request("/settings/notifications", { headers: { cookie } })
    ).text();
    // An account that never chose shows no opted-in reasons; six checked boxes under
    // an unchecked "Email me" was the contradiction.
    expect(page).toMatch(/<fieldset[^>]*disabled/);
    expect(page).not.toMatch(/name="event_[a-z_]+" value="1" checked/);
    expect(page).toContain("Email me about the events below");
  });

  test("saving with email off keeps the per-reason choices instead of clearing them", async () => {
    const puts: Array<Record<string, unknown>> = [];
    const { web, signedIn } = fixture({
      notificationPrefs: { email: false, events: { merge: true, mention: false } },
      prefsPuts: puts,
    });
    const cookie = await signedIn();

    const response = await web.request("/settings/notifications", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    expect(puts[0]).toMatchObject({
      email: false,
      events: { merge: true, mention: false },
    });
  });

  test("the new-issue picker skips a repository the registry lists and the store lacks", async () => {
    const { web, signedIn } = fixture({
      userRepos: [
        { full_name: "acme/widgets", private: false, permissions: { push: true } },
        { full_name: "hubot/ghost", private: false, permissions: { push: true } },
      ],
    });
    const cookie = await signedIn();

    const page = await (await web.request("/new/issue", { headers: { cookie } })).text();
    expect(page).toContain("acme/widgets");
    // The registry can list a key this store has no record of; opening an issue there
    // is a 404, so it is not offered.
    expect(page).not.toContain("hubot/ghost");
  });
});

describe("the home repository list", () => {
  test("a row is one line, with the description beside the name", async () => {
    const { web, signedIn } = fixture({
      userRepos: [
        {
          full_name: "acme/widgets",
          private: false,
          description: "Widgets, jigs and the fixture library.",
        },
        { full_name: "octocat/enroute-041", private: false },
      ],
    });
    const cookie = await signedIn();
    const html = await (await web.request("/", { headers: { cookie } })).text();

    // A description on its own line made the row as tall as its text: one card held
    // 50px, 75px and 99px rows, and nothing shared a baseline. Inline, the row is dense,
    // and a repository without a description is the same height as one with.
    expect(html).toContain('<ul class="list list--repos">');
    expect(html).toContain(
      '<span class="list__desc" title="Widgets, jigs and the fixture library.">Widgets, jigs and the fixture library.</span>',
    );
    expect(html).not.toContain('class="list__meta"');
  });
});

describe("a page draws the state it can name", () => {
  test("a profile carries the open work its counts were already read from", async () => {
    const { web, store, signedIn } = fixture();
    const bucket = store.repo("acme/widgets");
    await bucket.issues.put(
      {
        id: "7",
        version: 1,
        number: 7,
        title: "Document the backup checksums",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    await bucket.pulls.put(
      {
        id: "8",
        version: 1,
        number: 8,
        title: "Warn when a signature fails to verify",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "warn",
        headSha: "e".repeat(40),
        baseRef: "main",
        baseSha: "f".repeat(40),
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    const cookie = await signedIn();

    const page = await (await web.request("/octocat", { headers: { cookie } })).text();

    // README, Profile: the person's work is open pulls and issues, not only the
    // repositories they own.
    expect(page).toContain("Open pull requests");
    expect(page).toContain("Warn when a signature fails to verify");
    expect(page).toContain("Open issues");
    expect(page).toContain("Document the backup checksums");
    expect(page).toContain('href="/acme/widgets/pulls?selected=8"');
    expect(page).toContain('href="/acme/widgets/issues?selected=7"');
    // The store keeps epoch seconds and the card reads a date: without the conversion
    // every row said "updated 1970-01-21".
    expect(page).not.toContain("1970-01-");
    expect(page).toMatch(/updated <time datetime="[^"]+"/);
  });

  test("the repository page states the head commit's checks, and no chip when there are none", async () => {
    const head = {
      sha: "c".repeat(40),
      commit: {
        message: "warn when a signature fails",
        author: { name: "anner", date: new Date(NOW * 1000).toISOString() },
      },
    };
    const passing = fixture({
      head,
      checkRuns: [
        { status: "completed", conclusion: "success" },
        { status: "completed", conclusion: "skipped" },
      ],
    });
    const page = await (await passing.web.request("/acme/widgets")).text();
    expect(page).toContain("Checks passing · 2");

    const failing = fixture({
      head,
      checkRuns: [{ status: "completed", conclusion: "failure" }],
      statuses: ["success"],
    });
    const failed = await (await failing.web.request("/acme/widgets")).text();
    expect(failed).toContain("Checks failing · 1 of 2");

    // Nothing ran: a green mark nobody earned is the one claim a state colour must
    // not make, so the chip is absent rather than "passing".
    const idle = fixture({ head });
    const quiet = await (await idle.web.request("/acme/widgets")).text();
    expect(quiet).not.toContain("Checks passing");
  });

  test("the watch and star toggles show their own counts and their state", async () => {
    const watched = fixture({
      repo: {
        viewer_starred: true,
        viewer_watching: true,
        stargazers_count: 4,
        // `watchers_count` is the star alias on GitHub; the button must read this one.
        subscribers_count: 3,
      },
    });
    const page = await (await watched.web.request("/acme/widgets")).text();
    expect(page).toContain('Watching<span class="pill pill--plain">3</span>');
    expect(page).toContain('Starred<span class="pill pill--plain">4</span>');
    expect(page).toContain('aria-pressed="true"');

    const off = fixture({
      repo: {
        viewer_starred: false,
        viewer_watching: false,
        stargazers_count: 4,
        subscribers_count: 3,
      },
    });
    const idle = await (await off.web.request("/acme/widgets")).text();
    expect(idle).toContain('Watch<span class="pill pill--plain">3</span>');
    expect(idle).toContain('Star<span class="pill pill--plain">4</span>');
    expect(idle).not.toContain('aria-pressed="true"');
  });
});

describe("a request for changes in the pull pane (0076)", () => {
  const WHEN = new Date(NOW * 1000).toISOString();
  const PULL = {
    number: 2,
    title: "Warn when a signature fails to verify",
    body: "The verifier now refuses the branch that drops the digest.",
    state: "open",
    draft: false,
    merged: false,
    user: { login: "anner" },
    head: { ref: "warn", sha: "e".repeat(40) },
    base: { ref: "main", sha: "f".repeat(40) },
    created_at: WHEN,
    updated_at: WHEN,
  };

  test("the banner names the reviewer and the dismissal is offered to a writer", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullReviews: [
        {
          id: 9,
          state: "CHANGES_REQUESTED",
          body: "The digest is dropped in this branch.",
          submitted_at: WHEN,
          user: { login: "bjorn" },
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/pulls?selected=2", { headers: { cookie } })
    ).text();

    expect(page).toContain('class="con__hold"');
    expect(page).toContain("@bjorn");
    expect(page).toContain("Merging waits for a new approval");
    expect(page).toContain('action="/acme/widgets/pull/2/reviews/9/dismiss"');
    expect(page).toContain('name="message"');
    // The gate's own sentence is in the facts rail, beside the banner.
    expect(page).toContain("Changes requested by @bjorn");
  });

  test("a dismissed review is drawn as dismissed and does not hold", async () => {
    const { web, signedIn } = fixture({
      pulls: [PULL],
      pull: PULL,
      pullReviews: [
        {
          id: 9,
          state: "DISMISSED",
          body: "The digest is dropped in this branch.",
          submitted_at: WHEN,
          user: { login: "bjorn" },
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/pulls?selected=2", { headers: { cookie } })
    ).text();

    expect(page).not.toContain('class="con__hold"');
    expect(page).toContain("dismissed");
  });
});

describe("repository access settings (0077)", () => {
  function posted(cookie: string, body: Record<string, string>) {
    return {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams(body).toString(),
    };
  }

  test("the card lists the grants and offers the form", async () => {
    const { web, signedIn } = await fixture({
      collaborators: [
        { login: "alice", role_name: "write" },
        { login: "bob", role_name: "admin" },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/settings/access", { headers: { cookie } })
    ).text();

    expect(page).toContain("Collaborators");
    expect(page).toContain("alice");
    expect(page).toContain("Write");
    expect(page).toContain("bob");
    expect(page).toContain("Remove");
    expect(page).toContain('action="/acme/widgets/settings/access"');
    expect(page).toContain('action="/acme/widgets/settings/access/remove"');
  });

  test("adding and removing go through the API and come back to the card", async () => {
    const writes: Array<{ method: string; login: string; permission?: string }> = [];
    const { web, signedIn } = await fixture({ collaboratorWrites: writes });
    const cookie = await signedIn();

    const added = await web.request(
      "/acme/widgets/settings/access",
      posted(cookie, { login: "carol", role: "admin" }),
    );
    expect(added.status).toBe(303);
    expect(added.headers.get("location")).toBe("/acme/widgets/settings/access?status=added");

    const removed = await web.request(
      "/acme/widgets/settings/access/remove",
      posted(cookie, { login: "alice" }),
    );
    expect(removed.status).toBe(303);
    expect(removed.headers.get("location")).toBe("/acme/widgets/settings/access?status=removed");

    expect(writes).toEqual([
      { method: "PUT", login: "carol", permission: "admin" },
      { method: "DELETE", login: "alice" },
    ]);
  });

  test("a writer who does not administer is refused the page and the action", async () => {
    const { web, signedIn } = await fixture({
      repo: { permissions: { admin: false, push: true, pull: true } },
    });
    const cookie = await signedIn();

    const page = await web.request("/acme/widgets/settings/access", { headers: { cookie } });
    expect(page.status).toBe(403);

    const added = await web.request(
      "/acme/widgets/settings/access",
      posted(cookie, { login: "carol", role: "write" }),
    );
    expect(added.status).toBe(403);
  });
});
