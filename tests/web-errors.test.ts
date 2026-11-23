import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import { attachIdentity } from "../src/identity/registry";
import { createIdentityService } from "../src/identity/service";
import { createMemoryIdentityStore } from "../src/identity/store";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { EnrouteError } from "../src/enroute/grpc/status";
import { createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";
import type { RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const REPOSITORY: EnrouteRepository = {
  key: "acme/widgets",
  defaultBranch: "refs/heads/main",
  lastPush: NOW,
  objectFormat: "sha1",
};

/**
 * An Enroute that answers nothing at all.
 *
 * A real outage looks like this: every call fails, so a page that reaches for any part
 * of the repository sees "cannot reach the forge" rather than an empty, plausible
 * repository.
 */
function offline(message = "connection refused"): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new EnrouteError(14, message);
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

/** An Enroute that knows one repository, and fails the way `getRepository` does. */
function lookup(getRepository: (key: string) => Promise<EnrouteRepository>): EnrouteClient {
  return {
    ...offline(),
    getRepository,
  };
}

function metadata(key: string, isPrivate: boolean): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    homepage: "",
    topics: [],
    private: isPrivate,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

/**
 * The whole app, with the web tier reading the API over its real routes: the point of
 * these tests is which status survives that round trip, so nothing may be stubbed in
 * between.
 */
function fixture(enroute: EnrouteClient) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-errors-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(metadata("acme/widgets", false), 0);
  store.repositories.put(metadata("acme/hidden", true), 0);

  const now = () => NOW;
  const identity = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now,
    publicUrl: "http://github.localhost",
  });
  attachIdentity(store, identity);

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
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now,
    },
  });

  /** A browser that has signed in, holding the claims the API reads the groups from. */
  async function signedIn(groups: string[]): Promise<string> {
    const token = await session.issue(
      { sub: `user-${groups.join("+") || "none"}`, login: "octocat", groups },
      NOW,
    );
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  }

  return { app, signedIn, identity, store };
}

function html(response: Response): Promise<string> {
  return response.text();
}

describe("the web tier keeps the status the API gave it", () => {
  test("an unreachable forge is 502, never 404", async () => {
    const { app, signedIn } = fixture(offline());
    const cookie = await signedIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/widgets", { headers: { cookie } });
    expect(response.status).toBe(502);

    const page = await html(response);
    // The status is the page title; the framework's PageHeader owns the markup around it.
    expect(page).toMatch(/<h1[^>]*>\s*(?:<span>)?502(?:<\/span>)?\s*<\/h1>/);
    expect(page).toContain("could not be reached");
    expect(page).toContain("temporary");
    // The old copy: a reader was told the repository does not exist during an outage.
    expect(page).not.toContain("Repository not found");
    // A repository that may exist must not be offered a "create it" link.
    expect(page).not.toContain('class="btn btn--primary" href="/new"');
  });

  test("a refusal from the API is a 403 that names the permission", async () => {
    const { app, signedIn } = fixture(lookup(async () => REPOSITORY));
    // Signed in, but with no `korrekt:acme:write` claim: the API refuses the write.
    const cookie = await signedIn([]);

    const response = await app.request("/acme/widgets/pulls", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "title=A+pull&head=feature&base=main",
    });
    expect(response.status).toBe(403);

    const page = await html(response);
    expect(page).toMatch(/<h1[^>]*>\s*(?:<span>)?403(?:<\/span>)?\s*<\/h1>/);
    expect(page).toContain("does not have permission");
    // The API said which permission, and the page repeats it.
    expect(page).toContain("push");
    expect(page).not.toContain("Repository not found");
    expect(page).not.toContain("could not be reached");
    expect(page).not.toContain('class="btn btn--primary" href="/new"');
  });

  test("an unmatched address and a route's c.notFound() both render the shell", async () => {
    const { app, signedIn } = fixture(lookup(async () => REPOSITORY));
    const cookie = await signedIn(["korrekt:acme:admin"]);

    for (const path of [
      // No route matches at all.
      "/zzz/yyy/xxx/qqq",
      // The route matches and refuses the section with c.notFound().
      "/acme/widgets/settings/protection",
    ]) {
      const response = await app.request(path, { headers: { cookie } });
      expect(response.status).toBe(404);
      const page = await response.text();
      expect(page).toContain("<!DOCTYPE html>");
      expect(page).toContain('href="/"');
      // The shell still knows the viewer it was signed in as.
      expect(page).toContain('aria-label="Create new"');
      expect(page).not.toBe("404 Not Found\n");
    }

    // An API caller is not a reader: it keeps the API's plain answer, not the shell.
    for (const request of [
      { path: "/api/v3/nope", host: "github.localhost" },
      { path: "/nope", host: "api.github.localhost" },
    ]) {
      const response = await app.request(request.path, {
        headers: { host: request.host, cookie },
      });
      expect(response.status).toBe(404);
      // Whatever the API's shape is, it is not a page.
      expect(response.headers.get("content-type")).not.toContain("text/html");
    }
  });

  test("a repository that genuinely does not exist is still 404", async () => {
    const { app, signedIn } = fixture(
      lookup(async (key) => {
        throw new EnrouteError(5, `no such repository: ${key}`);
      }),
    );
    const cookie = await signedIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/missing", { headers: { cookie } });
    expect(response.status).toBe(404);

    const page = await html(response);
    expect(page).toContain("Repository not found.");
    expect(page).not.toContain("could not be reached");
  });

  test("a refused session is 401, while an anonymous visit keeps 404", async () => {
    const { app } = fixture(lookup(async () => REPOSITORY));

    // A stale or forged cookie is an identity the API refused. That is "you are not who
    // you say", and the page says so instead of claiming the repository is missing.
    const stale = await app.request("/acme/hidden", {
      headers: { cookie: "korrekt_session=not-a-session" },
    });
    expect(stale.status).toBe(401);

    const page = await html(stale);
    expect(page).toContain("session is no longer accepted");
    expect(page).not.toContain("Repository not found");

    // Nobody presented an identity here, and public browsing is the point of the forge
    // (D31): the API challenges a credential-less request, and GitHub's 404 is the more
    // useful answer for a visitor who is not claiming to be anyone.
    const anonymous = await app.request("/acme/hidden");
    expect(anonymous.status).toBe(404);
  });
});

describe("a session is never handed out unrecorded", () => {
  test("a sign-in that cannot be recorded leaves the browser signed out", async () => {
    const { app, identity, store } = fixture(lookup(async () => REPOSITORY));
    await store.users.put({ id: "octocat", version: 1, login: "octocat", updatedAt: NOW }, 0);
    // A real code, minted while the audit log still works; the failure is the write
    // that would record the sign-in itself.
    const minted = await identity.mintSignInCode({
      login: "octocat",
      actor: { sub: "user-1", login: "octocat" },
    });
    store.audit.put = async () => {
      throw new Error("the audit log is unwritable");
    };

    const response = await app.request("/login/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "octocat", code: minted.code }).toString(),
    });

    // Audit is fail-closed (0038). A cookie set before the record would leave someone
    // signed in with nothing in the log saying so, which is the one outcome the rule
    // exists to prevent.
    expect(response.status).not.toBe(303);
    expect(response.headers.getSetCookie?.() ?? []).toEqual([]);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
