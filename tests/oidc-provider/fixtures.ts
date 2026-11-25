import { expect } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintCapability } from "../../src/ci/capability";
import { parsePipeline } from "../../src/ci/config";
import { createRun, leaseJob } from "../../src/ci/queue";
import {
  MAX_JOB_TOKEN_TTL_SECONDS,
  OIDC_DISCOVERY_PATH,
  OIDC_JWKS_PATH,
  OIDC_TOKEN_PATH,
  createOidcProvider,
  registerOidcRoutes,
} from "../../src/auth/oidc-provider";
import { verifyJwt, type JwkSet } from "../../src/auth/jwt";
import { mintToken } from "../../src/enroute/hooks/token";
import type { JobRecord, Store } from "../../src/store/types";
import { createJsonlStore } from "../../src/store/store";

export const SECRET = "oidc-provider-secret";
export const NOW = 1_700_000_000;
export const ISSUER = "https://forge.example";
export const REPO = "acme/widgets";
export const SHA = "a".repeat(40);

export const encoder = new TextEncoder();
export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A PKCS#8 PEM, which is the shape `KORREKT_OIDC_SIGNING_KEY` carries. */
export async function signingKey(): Promise<{ pem: string; publicJwk: Record<string, unknown> }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" } as never, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const body = (new Uint8Array(pkcs8).toBase64().match(/.{1,64}/g) ?? []).join("\n");
  const pem = `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----`;
  return {
    pem,
    publicJwk: (await crypto.subtle.exportKey("jwk", pair.publicKey)) as Record<string, unknown>,
  };
}

export function personToken(): string {
  return mintToken(
    { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"], exp: NOW + 3600, iat: NOW },
    SECRET,
  );
}

export interface Fixture {
  store: Store;
  job: JobRecord;
  capability: string;
}

export function appWith(fixture: Fixture, signingKeys: string[], ttlSeconds?: number): Hono {
  const app = new Hono();
  registerOidcRoutes(app, {
    issuer: ISSUER,
    signingKeys,
    store: fixture.store,
    tokenSecret: SECRET,
    now: () => NOW,
    ...(ttlSeconds !== undefined ? { tokenTtlSeconds: ttlSeconds } : {}),
  });
  return app;
}

/** One repository, one queued job, one running lease, one capability for it. */
export async function fixture(): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-oidc-provider-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  const parsed = parsePipeline(
    ["jobs:", "  build:", "    image: alpine:3.20", "    steps:", "      - run: echo build"].join(
      "\n",
    ),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));

  const repo = store.repo(REPO);
  const run = await createRun(repo, {
    repo: REPO,
    sha: SHA,
    ref: "refs/heads/main",
    event: "push",
    pipeline: parsed.pipeline,
    createdBy: "octocat",
    now: NOW,
  });
  const leased = await leaseJob(repo, { runner: "runner-1", leasedBy: "octocat", now: NOW });
  if (!leased || leased.runId !== run.id) throw new Error("the job was not leased");

  const minted = mintCapability({
    secret: SECRET,
    repo: REPO,
    sha: leased.sha,
    ref: leased.ref,
    refProtected: true,
    pipeline: leased.runId,
    pipelineNumber: leased.runNumber,
    job: leased.id,
    jobName: leased.name,
    login: "octocat",
    now: NOW,
    lifetimeSeconds: 600,
  });

  return { store, job: leased, capability: minted.token };
}

export async function harness(
  options: { ttlSeconds?: number; keys?: string[] } = {},
): Promise<Fixture & { app: Hono; pem: string; secondPem: string }> {
  const base = await fixture();
  const first = await signingKey();
  const second = await signingKey();
  return {
    ...base,
    app: appWith(base, options.keys ?? [first.pem], options.ttlSeconds),
    pem: first.pem,
    secondPem: second.pem,
  };
}

export async function discovery(app: Hono): Promise<Record<string, unknown>> {
  const response = await app.request(OIDC_DISCOVERY_PATH);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

export async function jwks(app: Hono): Promise<JwkSet> {
  const document = await discovery(app);
  const url = new URL(String(document.jwks_uri));
  const response = await app.request(url.pathname);
  expect(response.status).toBe(200);
  return (await response.json()) as JwkSet;
}

export function mintRequest(app: Hono, capability: string, body?: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(`${OIDC_TOKEN_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${capability}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}
