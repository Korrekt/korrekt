import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OidcIdentity } from "../../src/auth/oidc";
import { createIdentityService, IdentityError } from "../../src/identity/service";
import { createMemoryIdentityStore } from "../../src/identity/store";
import { createJsonlStore } from "../../src/store/store";
import type { Store } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const ORIGIN = "https://forge.example";

export const dirs: string[] = [];
export const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      await store.close();
    } catch {
      // Already closed.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "korrekt-providers-"));
  dirs.push(dataDir);
  const store = createJsonlStore({ dataDir, lock: false });
  stores.push(store);
  const clock = { now: NOW };
  const service = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now: () => clock.now,
    publicUrl: ORIGIN,
  });
  return { store, service, clock };
}

export async function person(store: Store, login: string, email: string): Promise<void> {
  await store.users.put(
    {
      id: login,
      version: 1,
      login,
      email,
      emails: [
        { address: email, primary: true, verified: true, visibility: "private", addedAt: NOW },
      ],
      updatedAt: NOW,
    },
    0,
  );
}

export function identity(overrides: Partial<OidcIdentity> = {}): OidcIdentity {
  return {
    sub: "subject-1",
    login: "ignored-by-korrekt",
    email: "alice@example.com",
    emailVerified: true,
    groups: [],
    ...overrides,
  };
}

export async function refusal(promise: Promise<unknown>): Promise<IdentityError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IdentityError) return error;
    throw error;
  }
  throw new Error("expected the request to be refused");
}

export const provider = (overrides: Record<string, unknown> = {}) => ({
  id: "okta",
  name: "Okta",
  issuer: "https://idp.example",
  clientId: "korrekt-client",
  clientSecret: "s3cret",
  autoLink: true,
  autoProvision: false,
  ...overrides,
});
