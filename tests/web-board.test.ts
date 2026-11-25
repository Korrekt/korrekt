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
 * The board pages (0085): a list that creates, and a board that moves a card with a plain
 * form post. The API is stubbed per path so the test reads what the page asked for rather
 * than what the projection happens to answer.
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function fixture(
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

describe("the board pages (0085)", () => {
  test("the list draws every board and one form that creates", async () => {
    const { web, signedIn } = fixture();
    const page = await (
      await web.request("/acme/widgets/projects", { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("Release 2.0");
    expect(page).toContain('action="/acme/widgets/projects"');
    expect(page).toContain("Create board");
  });

  test("the board draws a column per lane and a form on every card", async () => {
    const { web, signedIn } = fixture({ board: true });
    const response = await web.request("/acme/widgets/projects/7", {
      headers: { cookie: await signedIn() },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("What ships next");
    expect(page).toContain("Todo");
    expect(page).toContain("#41");
    expect(page).toContain("Passkeys");
    expect(page).toContain("No cards");
    // Move and remove are one form: the buttons say which, and both post to the card.
    expect(page).toContain('action="/acme/widgets/projects/7/cards/21"');
    expect(page).toContain('name="remove"');
    expect(page).toContain('action="/acme/widgets/projects/7/cards"');
  });

  test("a create posts the name and lands on the new board", async () => {
    const { web, writes, signedIn } = fixture();
    const response = await web.request("/acme/widgets/projects", {
      method: "POST",
      headers: {
        cookie: await signedIn(),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ name: "Release", body: "Next" }).toString(),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/projects/7");
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/repos/acme/widgets/projects",
        body: { name: "Release", body: "Next" },
      },
    ]);
  });

  test("a card is added by number and moved by column, and removed through the same form", async () => {
    const { web, writes, signedIn } = fixture({ board: true });
    const cookie = await signedIn();
    const form = { cookie, "content-type": "application/x-www-form-urlencoded" };

    await web.request("/acme/widgets/projects/7/cards", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ column_id: "11", number: "41" }).toString(),
    });
    await web.request("/acme/widgets/projects/7/cards/21", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ column_id: "12" }).toString(),
    });
    await web.request("/acme/widgets/projects/7/cards/21", {
      method: "POST",
      headers: form,
      body: new URLSearchParams({ column_id: "12", remove: "1" }).toString(),
    });

    expect(writes).toEqual([
      {
        method: "POST",
        path: "/repos/acme/widgets/projects/columns/11/cards",
        body: { number: 41 },
      },
      {
        method: "PATCH",
        path: "/repos/acme/widgets/projects/columns/cards/21",
        body: { column_id: 12 },
      },
      {
        method: "DELETE",
        path: "/repos/acme/widgets/projects/columns/cards/21",
        body: undefined,
      },
    ]);
  });

  test("a refusal is the API's own sentence, not a page that pretends it worked", async () => {
    const { web, signedIn } = fixture({
      board: true,
      fail: (path, method) => method !== "GET" && path.endsWith("/cards"),
    });
    const response = await web.request("/acme/widgets/projects/7/cards", {
      method: "POST",
      headers: {
        cookie: await signedIn(),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ column_id: "11", number: "41" }).toString(),
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("that board is read only");
  });
});

describe("an organisation board's pages (0088)", () => {
  const GROUP = { login: "acme", name: "Acme" };

  test("the list draws the board and, for an admin, the form that makes one", async () => {
    const { web, signedIn } = fixture({ board: true });
    const page = await (
      await web.request("/groups/acme/projects", { headers: { cookie: await signedIn() } })
    ).text();
    expect(page).toContain("Release 2.0");
    expect(page).toContain('action="/groups/acme/projects"');
  });

  test("a card names its repository and both halves of the move form post", async () => {
    const { web, writes, signedIn } = fixture({ board: true });
    const cookie = await signedIn();
    const page = await (
      await web.request("/groups/acme/projects/7", { headers: { cookie } })
    ).text();
    // The board page needs the organisation to exist; it renders the API's answer either way.
    expect(page).toContain("#41");
    expect(page).toContain('name="repository"');

    await web.request("/groups/acme/projects/7/cards", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        column_id: "11",
        repository: "acme/widgets",
        number: "7",
      }).toString(),
    });
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/orgs/acme/projects/columns/11/cards",
        body: { repository: "acme/widgets", number: 7 },
      },
    ]);
  });
});
