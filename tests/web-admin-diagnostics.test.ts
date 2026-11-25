import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createJsonlStore } from "../src/store/store";
import { createWeb } from "../src/web/index";

const NOW = 1_700_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

const ANSWER = {
  schema: { stored: 13, corruption: null },
  queues: [
    { kind: "webhook", state: "queued", count: 2, oldest_age_seconds: 125 },
    { kind: "mail", state: "leased", count: 1, oldest_age_seconds: 30 },
  ],
  store: {
    leader: "rqlite-1:4002",
    state: "Leader",
    applied_index: 97,
    last_log_index: 100,
  },
};

async function fixture(options: { answer?: unknown; refuse?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-diagnostics-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  const deps = {
    enroute: {} as EnrouteClient,
    store,
    registry: {
      ready: () => true,
      has: () => false,
      keys: () => [],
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
  } as ApiDeps;

  const api = {
    fetch: async (request: Request): Promise<Response> => {
      const path = new URL(request.url).pathname;
      if (path === "/admin/diagnostics") {
        if (options.refuse) return jsonResponse({ message: "Not Found" }, 404);
        return jsonResponse(options.answer ?? ANSWER);
      }
      return jsonResponse({ message: "Not Found" }, 404);
    },
  };

  const session = createSessionService({ secret: "session-secret", publicUrl: deps.publicUrl });
  const web = createWeb({
    api: api as never,
    deps,
    session,
    sessionSecret: "session-secret",
    tokenSecret: "test-secret",
    publicUrl: deps.publicUrl,
    now: () => NOW,
  });

  async function signedIn(groups: string[]): Promise<string> {
    const token = await session.issue({ sub: "user-1", login: "root", groups }, NOW);
    if (!token) throw new Error("session service disabled");
    return `korrekt_session=${token}`;
  }

  return { web, signedIn };
}

describe("the diagnostics page", () => {
  test("renders the schema, the leader and a queue that is ageing", async () => {
    const { web, signedIn } = await fixture();
    const page = await (
      await web.request("/admin/diagnostics", {
        headers: { cookie: await signedIn(["korrekt:admin"]) },
      })
    ).text();

    expect(page).toContain("Diagnostics");
    expect(page).toContain("schema <code>13</code>");
    expect(page).toContain("rqlite-1:4002");
    expect(page).toContain("Leader");
    // applied of last, and how far behind that is.
    expect(page).toContain("97");
    expect(page).toContain("3 entries behind");
    expect(page).toContain("webhook");
    expect(page).toContain("queued");
    expect(page).toContain("2m");
  });

  test("says corruption out loud, and what it costs", async () => {
    const { web, signedIn } = await fixture({
      answer: {
        ...ANSWER,
        schema: { stored: 12, corruption: "log 3 has a bad frame" },
      },
    });
    const page = await (
      await web.request("/admin/diagnostics", {
        headers: { cookie: await signedIn(["korrekt:admin"]) },
      })
    ).text();

    expect(page).toContain("log 3 has a bad frame");
    expect(page).toContain("refuses to serve");
    // The schema mismatch is named too, not folded into the corruption sentence.
    expect(page).toContain("this binary speaks");
  });

  test("a non-administrator is refused, not shown a half page", async () => {
    const { web, signedIn } = await fixture({ refuse: true });
    const response = await web.request("/admin/diagnostics", {
      headers: { cookie: await signedIn([]) },
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Admin access is required");
  });
});
