import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import { attachIdentity } from "../../src/identity/registry";
import { createIdentityService } from "../../src/identity/service";
import { createMemoryIdentityStore } from "../../src/identity/store";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { EnrouteRepository } from "../../src/enroute/api/repository";
import { EnrouteError } from "../../src/enroute/grpc/status";
import { createSessionService } from "../../src/auth/session";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";

export const NOW = 1_700_000_000;

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export const REPOSITORY: EnrouteRepository = {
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
export function offline(message = "connection refused"): EnrouteClient {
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
export function lookup(getRepository: (key: string) => Promise<EnrouteRepository>): EnrouteClient {
  return {
    ...offline(),
    getRepository,
  };
}

export function metadata(key: string, isPrivate: boolean): RepositoryMeta {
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
export function fixture(enroute: EnrouteClient) {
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

  return { app, signedIn, identity, store, deps };
}

export function html(response: Response): Promise<string> {
  return response.text();
}
