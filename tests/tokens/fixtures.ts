import { createApp } from "../../src/app";
import { signIn } from "../sign-in";
import type { ApiDeps } from "../../src/api/v3/helpers";
import {
  ACCESS_TOKEN_SCOPES,
  LEGACY_USER_TOKEN_REASON,
  hashAccessToken,
  mintAccessToken,
  verifyAccessToken,
  type MintedAccessToken,
} from "../../src/auth/access-token";
import { authenticate } from "../../src/auth/authenticate";
import { mintRunnerToken } from "../../src/auth/runner";
import { createSessionService } from "../../src/auth/session";
import { mintCapability } from "../../src/ci/capability";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { migrate, loadMigrations } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import type { TokenRegistry } from "../../src/store/types";

export const SECRET = "token-registry-secret";
// Two hundred seconds into a five-minute bucket, so an advance of 120 seconds stays in it.
export const NOW = 1_700_000_000;

export const closers: Array<() => void> = [];

export function cleanup(): void {
  for (const close of closers.splice(0)) close();
}

export interface Harness {
  store: SqlStore;
  driver: ReturnType<typeof sqliteDriver>;
  /** The store's clock, injectable so last-used buckets are testable. */
  clock: { now: number };
}

export async function harness(): Promise<Harness> {
  const driver = sqliteDriver();
  const clock = { now: NOW };
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({
    driver,
    now: () => clock.now,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());
  return { store, driver, clock };
}

export function mint(overrides: { expiresAt?: number } = {}): MintedAccessToken {
  return mintAccessToken({
    name: "laptop",
    sub: "user-1",
    login: "octocat",
    groups: ["korrekt:acme:write"],
    scopes: ACCESS_TOKEN_SCOPES,
    now: NOW,
    expiresAt: overrides.expiresAt ?? NOW + 3600,
  });
}

export async function create(store: SqlStore, minted: MintedAccessToken): Promise<void> {
  await store.tokens.create(minted.record, minted.hash);
}

export function bearer(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

export function offline(): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new Error("no forge in this test");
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

export async function web() {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store: SqlStore = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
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
    tokens: store.tokens,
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
    now: () => NOW,
    authorize: { tokenSecret: "test-secret", tokens: store.tokens },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });
  closers.push(() => store.close());

  const cookie = await signIn({ session, store, now: () => NOW });
  return { app, cookie, store };
}
