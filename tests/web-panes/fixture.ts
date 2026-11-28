import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createSessionService } from "../../src/auth/session";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";
import { createWeb, type WebDeps } from "../../src/web/index";
import {
  BINARY_BYTES,
  BLAME_RANGES,
  FILE_TREE,
  IMAGE_BYTES,
  ISSUE,
  NOW,
  OTHER_ISSUE,
  REPO,
  dirs,
  jsonResponse,
} from "./fixtures";
import type { FixtureOptions } from "./fixtures";
import { secondRepoStub } from "./fixture-second";
import { pullStub } from "./fixture-pulls";

export function fixture(options: FixtureOptions = {}) {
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
      const pulled = pullStub(url, request, options);
      if (pulled) return pulled;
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
      if (url.pathname === "/repos/acme/widgets/issues") {
        return jsonResponse(options.issues ?? [{ ...ISSUE, ...options.issue }]);
      }
      if (url.pathname === "/repos/acme/widgets/projects") {
        return jsonResponse(options.projects ?? []);
      }
      const board = /^\/repos\/acme\/widgets\/projects\/(\d+)\/board$/.exec(url.pathname);
      if (board) {
        return options.board
          ? jsonResponse(options.board)
          : jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.pathname === "/repos/acme/widgets/issues/1/subtasks") {
        return jsonResponse(options.subtasks ?? []);
      }
      if (url.pathname === "/repos/acme/widgets/pulls/1/files") {
        return jsonResponse(options.files ?? []);
      }
      if (url.pathname === "/repos/acme/widgets/issues/1/comments" && request.method === "GET") {
        return jsonResponse(options.comments ?? []);
      }
      if (url.pathname === "/repos/acme/widgets/issues/1/comments" && request.method === "POST") {
        const body = (await request.json()) as { body?: string };
        if (options.commentPostFailure) {
          return jsonResponse({ message: "body is required." }, options.commentPostFailure);
        }
        options.commentPosts?.push(body.body ?? "");
        return jsonResponse({ id: 9001, body: body.body }, 201);
      }
      // A reply's files name the comment the POST just made (0099).
      if (url.pathname === "/repos/acme/widgets/issues/comments/9001/attachments") {
        options.commentFiles?.push(url.searchParams.get("name") ?? "");
        return jsonResponse({ id: 1, name: url.searchParams.get("name") ?? "" }, 201);
      }
      if (url.pathname === "/repos/acme/widgets/issues/1/dependencies") {
        return jsonResponse(options.dependencies ?? { blocked_by: [], blocking: [] });
      }
      // The two dependency writes the facts row makes (0082, 0110): add names an issue,
      // remove names one plus, for a row away from home, its repository in the query.
      if (
        url.pathname === "/repos/acme/widgets/issues/1/dependencies/blocked_by" &&
        request.method === "POST"
      ) {
        const body = (await request.json()) as Record<string, unknown>;
        options.dependencyPosts?.push(body);
        return jsonResponse({ message: "created" }, 201);
      }
      if (
        /^\/repos\/acme\/widgets\/issues\/1\/dependencies\/blocked_by\/\d+$/.test(url.pathname) &&
        request.method === "DELETE"
      ) {
        options.dependencyRemovals?.push(`${url.pathname}${url.search}`);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/repos/acme/widgets/issues/1" && request.method === "PATCH") {
        options.issuePatches?.push((await request.json()) as Record<string, unknown>);
      }
      if (url.pathname === "/repos/acme/widgets/issues/1") {
        return jsonResponse({ ...ISSUE, ...options.issue });
      }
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
      // The console that spans repositories reads a second one (0112).
      const second = secondRepoStub(url, options);
      if (second) return second;
      if (url.pathname === "/repositories") return jsonResponse([]);
      if (url.pathname === "/user/repos") return jsonResponse(options.userRepos ?? []);
      if (url.pathname === "/user/starred") return jsonResponse(options.starred ?? []);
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
