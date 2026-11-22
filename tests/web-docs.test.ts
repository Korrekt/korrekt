import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import { createApp } from "../src/app";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;

/** The documentation site reads files, not the API; a forge that refuses everything is
 *  the strictest possible fixture. */
const offline: EnrouteClient = (() => {
  const refuse = async (): Promise<never> => {
    throw new EnrouteError(14, "connection refused");
  };
  return {
    createRepository: refuse,
    getRepository: refuse,
    listRepositories: refuse,
    listAllRepositories: refuse,
    deleteRepository: refuse,
    listRefs: refuse,
    updateRefs: refuse,
    isAncestor: refuse,
    getObject: refuse,
    listTree: refuse,
    listCommits: refuse,
    diffCommit: refuse,
    findMergeBases: refuse,
    createCommit: refuse,
    close: () => {},
  };
})();

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-docs-"));
  const store = createJsonlStore({ dataDir: dir, lock: false });
  const now = () => NOW;
  const deps: ApiDeps = {
    enroute: offline,
    store,
    registry: {
      ready: () => false,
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
    now,
  };
  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: () => false,
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now,
    authorize: { tokenSecret: "test-secret" },
    api: {
      deps,
      apiHost: "api.github.localhost",
      publicUrl: "http://github.localhost",
    },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: true,
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now,
    },
  });

  return {
    app,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

let shared: ReturnType<typeof fixture> | undefined;

afterEach(() => {
  shared?.cleanup();
  shared = undefined;
});

const page = async (path: string): Promise<Response> => {
  shared ??= fixture();
  return shared.app.request(path);
};

describe("the documentation site", () => {
  test("the index lists the published areas, without a session", async () => {
    const response = await page("/docs");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Korrekt documentation");
    expect(body).toContain('href="/docs/user/repositories"');
    expect(body).toContain('href="/docs/admin/installation"');
  });

  test("a page renders with its own title", async () => {
    const response = await page("/docs/admin/operations");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Operations");
    expect(body).toContain("Backup");
  });

  test("relative links between pages become site routes", async () => {
    const response = await page("/docs/user/issues-and-pulls");
    expect(response.status).toBe(200);
    const body = await response.text();
    // proposals.md is a sibling of issues-and-pulls.md.
    expect(body).toContain('href="/docs/user/proposals"');
    expect(body).not.toContain('href="./proposals.md"');
  });

  test("links to unpublished material do not leak a route", async () => {
    const response = await page("/docs/user/repositories");
    const body = await response.text();
    expect(body).not.toContain("/docs/contributor");
  });

  test("development material is not served", async () => {
    for (const path of [
      "/docs/contributor/architecture",
      "/docs/contributor/decisions/0007-persistence-rqlite",
      "/docs/contributor/roadmap",
    ]) {
      const response = await page(path);
      expect(response.status).toBe(404);
    }
  });

  test("unknown and malformed slugs are 404", async () => {
    for (const path of [
      "/docs/user/does-not-exist",
      "/docs/user/README",
      "/docs/user/..%2F..%2FAGENTS",
      "/docs/nope/operations",
    ]) {
      const response = await page(path);
      expect(response.status).toBe(404);
    }
  });

  test("the index's own links point at the pages they name", async () => {
    const body = await (await page("/docs")).text();
    // The nav links were fine, which hid the bug: the article's links were resolved
    // against the index's filename as if it were an area, so every one of them was
    // `/docs`. Scoping to the article is the difference between testing the nav and
    // testing the page.
    const article = /<article[^>]*>([\s\S]*?)<\/article>/.exec(body)?.[1] ?? "";
    expect(article).toContain('href="/docs/user/repositories"');
    expect(article).toContain('href="/docs/admin/operations"');
    expect(article).not.toContain('href="/docs"');
  });

  test("every published page in the index resolves", async () => {
    const index = await page("/docs");
    const body = await index.text();
    const routes = new Set(
      [...body.matchAll(/href="(\/docs\/(?:user|admin)\/[a-z0-9-]+)"/g)].map(
        (match) => match[1] ?? "",
      ),
    );
    expect(routes.size).toBeGreaterThan(10);
    for (const route of routes) {
      const response = await page(route);
      expect(`${route} ${response.status}`).toBe(`${route} 200`);
    }
  });

  test("the nav lists only user and admin pages", async () => {
    const body = await (await page("/docs")).text();
    expect(body).toContain("/docs/user/ci");
    expect(body).toContain("/docs/admin/security");
    expect(body).not.toContain("/docs/admin/architecture");
  });
});
