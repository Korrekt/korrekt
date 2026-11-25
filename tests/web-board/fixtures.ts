import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createSessionService } from "../../src/auth/session";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";
import { createWeb, type WebDeps } from "../../src/web/index";

/**
 * The board pages (0085): a list that creates, and a board that moves a card with a plain
 * form post. The API is stubbed per path so the test reads what the page asked for rather
 * than what the projection happens to answer.
 */

export const NOW = 1_700_000_000;

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export const REPO = {
  id: 1,
  name: "widgets",
  full_name: "acme/widgets",
  private: false,
  default_branch: "main",
  permissions: { admin: true, push: true, pull: true },
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function fixture(
  options: { board?: boolean; fail?: (path: string, method: string) => boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-board-"));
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

  /** Every request the pages made, in order: the assertion is what the form sent. */
  const writes: Array<{ method: string; path: string; body: unknown }> = [];

  const deps: ApiDeps = {
    enroute: {} as EnrouteClient,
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
    now: () => NOW,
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
      if (options.fail?.(url.pathname, request.method)) {
        return jsonResponse({ message: "that board is read only" }, 403);
      }
      if (request.method !== "GET") {
        writes.push({
          method: request.method,
          path: url.pathname,
          body: request.body ? await request.json().catch(() => undefined) : undefined,
        });
      }
      if (url.pathname === "/repos/acme/widgets") return jsonResponse(REPO);
      if (url.pathname === "/orgs/acme") {
        return jsonResponse({ login: "acme", name: "Acme", description: "" });
      }
      if (url.pathname === "/orgs/acme/projects") {
        if (request.method === "POST") return jsonResponse({ id: 7, name: "Release" }, 201);
        return jsonResponse([{ id: 7, name: "Release 2.0", body: "Next", state: "open" }]);
      }
      if (url.pathname === "/orgs/acme/projects/7/board") {
        return jsonResponse({
          project: { id: 7, name: "Release 2.0", body: "", state: "open" },
          columns: [
            {
              id: 11,
              name: "Todo",
              cards: [
                {
                  id: 21,
                  number: 41,
                  title: "Passkeys",
                  content_type: "Issue",
                  repository: "acme/widgets",
                },
              ],
            },
          ],
        });
      }
      if (url.pathname === "/repos/acme/widgets/projects") {
        if (request.method === "POST") return jsonResponse({ id: 7, name: "Release" }, 201);
        return jsonResponse([{ id: 7, name: "Release 2.0", body: "Next", state: "open" }]);
      }
      if (options.board && url.pathname === "/repos/acme/widgets/projects/7/board") {
        return jsonResponse({
          project: { id: 7, name: "Release 2.0", body: "What ships next", state: "open" },
          columns: [
            {
              id: 11,
              name: "Todo",
              cards: [{ id: 21, number: 41, title: "Passkeys", content_type: "Issue" }],
            },
            { id: 12, name: "In progress", cards: [] },
          ],
        });
      }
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
    now: () => NOW,
  });

  async function signedIn(): Promise<string> {
    const token = await session.issue(
      { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"] },
      NOW,
    );
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  }

  return { web, writes, signedIn };
}
