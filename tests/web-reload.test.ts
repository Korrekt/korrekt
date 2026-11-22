import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";
import { publishReload } from "../src/web/reload";

const NOW = 1_700_000_000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function offline(): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new Error("the forge is not needed to render the sign-in page");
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
}

/** Enough of an app to render the sign-in page, which is the page most likely to be open. */
function pageApp(options: { liveReload?: boolean; build?: () => string }) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-reload-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  const deps: ApiDeps = {
    enroute: offline(),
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
  };
  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  return createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    ...options,
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: false,
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });
}

/**
 * The development hot reload (0065): the server is the only judge of what is current, so a
 * page compares the stamp it was rendered from with the one the server publishes.
 *
 * What matters is the boundary — the endpoint and the script exist only in development.
 * Dev-only code that leaks into a served page is the kind of thing nobody notices until it
 * is in production.
 */
const appWith = (options: { liveReload?: boolean; build?: () => string }) =>
  createApp({
    hooksUrl: "http://forge.example.com/enroute/hooks",
    getHookPublicKey: () => "not used here",
    now: () => 1_700_000_000,
    authorize: { tokenSecret: "test-secret" },
    ...options,
  });

describe("the development hot reload", () => {
  test("does not exist when the flag is off", async () => {
    const answer = await appWith({}).request("/dev/reload");
    expect(answer.status).toBe(404);
  });

  test("streams the build a page that is already open was rendered from", async () => {
    const app = appWith({ liveReload: true, build: () => "stamp-1" });
    const answer = await app.request("/dev/reload");

    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toContain("text/event-stream");

    const reader = answer.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: build");
    expect(first).toContain("stamp-1");

    // Letting go of the stream is what a closed tab does; it must not leave a listener
    // behind that writes to a dead response on the next publish.
    await reader.cancel();
    expect(() => publishReload("stamp-2")).not.toThrow();
  });

  test("puts the script on a page only when the flag is on", async () => {
    const development = await pageApp({ liveReload: true, build: () => "stamp-1" }).request(
      "/login",
    );
    const html = await development.text();
    expect(html).toContain('meta name="korrekt-build" content="stamp-1"');
    expect(html).toContain("/dev/reload");

    const production = await pageApp({ build: () => "stamp-1" }).request("/login");
    const served = await production.text();
    // The stamp stays: telling a stale page from a stale build is worth knowing everywhere.
    expect(served).toContain('meta name="korrekt-build" content="stamp-1"');
    expect(served).not.toContain("/dev/reload");
  });
});
