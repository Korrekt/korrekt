import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function offline(): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new Error("the forge is not needed for a display preference");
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

async function fixture(publicUrl = "http://github.localhost") {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-density-"));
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
    publicUrl,
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl,
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: false,
      tokenSecret: "test-secret",
      publicUrl,
      now: () => NOW,
      emailSignIn: false,
    },
  });

  return app;
}

function setDensity(body: Record<string, string>) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    redirect: "manual" as const,
  };
}

describe("row density", () => {
  test("dense is the default and an unknown cookie does not change it", async () => {
    const app = await fixture();
    expect(await (await app.request("/")).text()).toContain(
      'data-density="dense"',
    );

    const unknown = await app.request("/", {
      headers: { cookie: "korrekt_density=roomy" },
    });
    expect(await unknown.text()).toContain('data-density="dense"');
  });

  test("a saved preference is on the html element", async () => {
    const app = await fixture();
    const page = await app.request("/", {
      headers: { cookie: "korrekt_density=comfortable" },
    });
    expect(await page.text()).toContain('data-density="comfortable"');
  });

  test("the form writes the cookie and returns where it came from", async () => {
    const app = await fixture();
    const saved = await app.request(
      "/settings/density",
      setDensity({ density: "comfortable", next: "/settings/appearance" }),
    );
    expect(saved.status).toBe(303);
    expect(saved.headers.get("set-cookie")).toContain(
      "korrekt_density=comfortable",
    );
    expect(saved.headers.get("set-cookie")).toContain("Path=/");
    expect(saved.headers.get("set-cookie")).toContain("SameSite=Lax");
    expect(saved.headers.get("location")).toBe("/settings/appearance");

    // Only one value, and only one of the two: a typo must not become a third density.
    const refused = await app.request(
      "/settings/density",
      setDensity({ density: "roomy" }),
    );
    expect(refused.status).toBe(400);
    expect(refused.headers.get("set-cookie")).toBeNull();

    const missing = await app.request("/settings/density", setDensity({}));
    expect(missing.status).toBe(400);

    const offsite = await app.request(
      "/settings/density",
      setDensity({ density: "dense", next: "//evil.example/steal" }),
    );
    expect(offsite.headers.get("location")).toBe("/");
  });

  test("the cookie is Secure only where the public URL is https", async () => {
    const plain = await fixture();
    const http = await plain.request(
      "/settings/density",
      setDensity({ density: "dense" }),
    );
    expect(http.headers.get("set-cookie")).not.toContain("Secure");

    const tls = await fixture("https://github.example");
    const https = await tls.request(
      "/settings/density",
      setDensity({ density: "dense" }),
    );
    expect(https.headers.get("set-cookie")).toContain("Secure");
  });
});
