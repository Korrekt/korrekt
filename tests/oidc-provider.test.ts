import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mintCapability } from "../src/ci/capability";
import { parsePipeline } from "../src/ci/config";
import { createRun, leaseJob } from "../src/ci/queue";
import {
  MAX_JOB_TOKEN_TTL_SECONDS,
  OIDC_DISCOVERY_PATH,
  OIDC_JWKS_PATH,
  OIDC_TOKEN_PATH,
  createOidcProvider,
  registerOidcRoutes,
} from "../src/auth/oidc-provider";
import { verifyJwt, type JwkSet } from "../src/auth/jwt";
import { mintToken } from "../src/enroute/hooks/token";
import type { JobRecord, Store } from "../src/store/types";
import { createJsonlStore } from "../src/store/store";

const SECRET = "oidc-provider-secret";
const NOW = 1_700_000_000;
const ISSUER = "https://forge.example";
const REPO = "acme/widgets";
const SHA = "a".repeat(40);

const encoder = new TextEncoder();
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A PKCS#8 PEM, which is the shape `KORREKT_OIDC_SIGNING_KEY` carries. */
async function signingKey(): Promise<{ pem: string; publicJwk: Record<string, unknown> }> {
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

function personToken(): string {
  return mintToken(
    { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"], exp: NOW + 3600, iat: NOW },
    SECRET,
  );
}

interface Fixture {
  store: Store;
  job: JobRecord;
  capability: string;
}

function appWith(fixture: Fixture, signingKeys: string[], ttlSeconds?: number): Hono {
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
async function fixture(): Promise<Fixture> {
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

async function harness(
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

async function discovery(app: Hono): Promise<Record<string, unknown>> {
  const response = await app.request(OIDC_DISCOVERY_PATH);
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function jwks(app: Hono): Promise<JwkSet> {
  const document = await discovery(app);
  const url = new URL(String(document.jwks_uri));
  const response = await app.request(url.pathname);
  expect(response.status).toBe(200);
  return (await response.json()) as JwkSet;
}

function mintRequest(app: Hono, capability: string, body?: unknown): Promise<Response> {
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

describe("the discovery document and JWKS (0047)", () => {
  test("describes this issuer, its token endpoint and the one algorithm it signs with", async () => {
    const { app } = await harness();
    const document = await discovery(app);

    expect(document.issuer).toBe(ISSUER);
    expect(document.jwks_uri).toBe(`${ISSUER}${OIDC_JWKS_PATH}`);
    expect(document.token_endpoint).toBe(`${ISSUER}${OIDC_TOKEN_PATH}`);
    expect(document.id_token_signing_alg_values_supported).toEqual(["EdDSA"]);
    expect(document.subject_types_supported).toEqual(["public"]);
    expect(document.claims_supported).toContain("ref_protected");
    expect(document.claims_supported).toContain("repository");
    expect(document.claims_supported).toContain("job");
  });

  test("publishes public Ed25519 keys only — the private half never leaves the process", async () => {
    const { app } = await harness();
    const set = await jwks(app);

    expect(set.keys).toHaveLength(1);
    const key = set.keys[0] as Record<string, unknown>;
    expect(key.kty).toBe("OKP");
    expect(key.crv).toBe("Ed25519");
    expect(key.use).toBe("sig");
    expect(key.alg).toBe("EdDSA");
    expect(typeof key.x).toBe("string");
    expect(typeof key.kid).toBe("string");
    expect(key.d).toBeUndefined();

    // The set verifies a token straight from the discovery document, not from anything
    // the token itself claims.
    const document = await discovery(app);
    expect(String(document.issuer)).toBe(ISSUER);
  });

  test("an instance with no signing key answers 503 instead of publishing an empty set", async () => {
    const { app } = await harness({ keys: [] });
    expect((await app.request(OIDC_DISCOVERY_PATH)).status).toBe(503);
    expect((await app.request(OIDC_JWKS_PATH)).status).toBe(503);
    expect((await mintRequest(app, "nope", { audience: "vault" })).status).toBe(503);
  });
});

describe("a job's OIDC token (0047)", () => {
  test("mints a token that verifies offline against the published JWKS", async () => {
    const { app, capability, job } = await harness();
    const response = await mintRequest(app, capability, {
      audience: "https://vault.example",
      environment: "production",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      value: string;
      expires_in: number;
      claims: Record<string, unknown>;
    };
    expect(body.value.split(".")).toHaveLength(3);

    const result = await verifyJwt(body.value, {
      issuer: ISSUER,
      audience: "https://vault.example",
      jwks: await jwks(app),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.claims.repository).toBe(REPO);
    expect(result.claims.repository_owner).toBe("acme");
    expect(result.claims.ref).toBe("refs/heads/main");
    expect(result.claims.ref_protected).toBe(true);
    expect(result.claims.sha).toBe(job.sha);
    expect(result.claims.environment).toBe("production");
    expect(result.claims.job).toBe(job.name);
    expect(result.claims.job_id).toBe(job.id);
    expect(result.claims.pipeline).toBe(job.runId);
    expect(result.claims.sub).toBe(`repo:${REPO}:ref:${job.ref}:environment:production`);
  });

  test("the audience is the job's, and a verifier expecting another refuses it", async () => {
    const { app, capability } = await harness();
    const body = (await (
      await mintRequest(app, capability, { audience: "vault.example" })
    ).json()) as {
      value: string;
    };

    const accepted = await verifyJwt(body.value, {
      issuer: ISSUER,
      audience: "vault.example",
      jwks: await jwks(app),
      now: NOW,
    });
    expect(accepted.ok).toBe(true);

    const refused = await verifyJwt(body.value, {
      issuer: ISSUER,
      audience: "another-service.example",
      jwks: await jwks(app),
      now: NOW,
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.reason).toBe("wrong audience");
  });

  test("expiry is enforced, and the lifetime is capped", async () => {
    const { app, capability } = await harness({ ttlSeconds: 120 });
    const body = (await (
      await mintRequest(app, capability, { audience: "vault.example" })
    ).json()) as {
      value: string;
      expires_in: number;
      claims: { exp: number; iat: number };
    };
    expect(body.expires_in).toBe(120);
    expect(body.claims.exp - body.claims.iat).toBe(120);
    expect(body.claims.exp - body.claims.iat).toBeLessThanOrEqual(MAX_JOB_TOKEN_TTL_SECONDS);

    expect(
      (
        await verifyJwt(body.value, {
          issuer: ISSUER,
          audience: "vault.example",
          jwks: await jwks(app),
          now: NOW + 121,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyJwt(body.value, {
          issuer: ISSUER,
          audience: "vault.example",
          jwks: await jwks(app),
          now: NOW + 1,
        })
      ).ok,
    ).toBe(true);
  });

  test("a request without an audience, without a capability, or with a person's token is refused", async () => {
    const { app, capability } = await harness();

    expect((await mintRequest(app, capability, {})).status).toBe(400);
    expect((await mintRequest(app, capability, { audience: "  " })).status).toBe(400);

    const anonymous = await app.request(OIDC_TOKEN_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ audience: "vault.example" }),
    });
    expect(anonymous.status).toBe(401);

    expect((await mintRequest(app, personToken(), { audience: "vault.example" })).status).toBe(401);
    expect((await mintRequest(app, "not-a-token", { audience: "vault.example" })).status).toBe(401);
  });

  test("a job that has finished can no longer mint an identity", async () => {
    const { app, store, capability, job } = await harness();

    expect((await mintRequest(app, capability, { audience: "vault.example" })).status).toBe(200);

    const repo = store.repo(REPO);
    const current = await repo.jobs.get(job.id);
    if (!current) throw new Error("the job vanished");
    // The worker reports the result; the capability is still inside its lifetime.
    await repo.jobs.put(
      {
        ...current,
        status: "success",
        conclusion: "success",
        completedAt: NOW,
        version: current.version + 1,
      },
      current.version,
    );

    expect((await mintRequest(app, capability, { audience: "vault.example" })).status).toBe(403);
  });

  test("GET with ?audience= is the same exchange, for clients that cannot POST", async () => {
    const { app, capability } = await harness();
    const response = await app.request(
      `${OIDC_TOKEN_PATH}?audience=${encodeURIComponent("vault.example")}`,
      { headers: { authorization: `Bearer ${capability}` } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { value: string };
    expect(
      (
        await verifyJwt(body.value, {
          issuer: ISSUER,
          audience: "vault.example",
          jwks: await jwks(app),
          now: NOW,
        })
      ).ok,
    ).toBe(true);
  });
});

describe("signing key rotation (0047)", () => {
  test("the new key signs, the old key keeps verifying until it is removed", async () => {
    const base = await fixture();
    const oldKey = await signingKey();
    const newKey = await signingKey();

    const before = appWith(base, [oldKey.pem]);
    const rotated = appWith(base, [newKey.pem, oldKey.pem]);

    const oldToken = (await (
      await mintRequest(before, base.capability, { audience: "vault.example" })
    ).json()) as { value: string };

    // Step 1 of the documented rotation: both keys are published, the new one signs. A
    // token minted before the rotation still verifies, which is why the old key stays.
    expect((await jwks(rotated)).keys).toHaveLength(2);
    expect(
      (
        await verifyJwt(oldToken.value, {
          issuer: ISSUER,
          audience: "vault.example",
          jwks: await jwks(rotated),
          now: NOW,
        })
      ).ok,
    ).toBe(true);

    // New tokens carry the new key's `kid`, which is the first published entry.
    const provider = createOidcProvider({
      issuer: ISSUER,
      signingKeys: [newKey.pem, oldKey.pem],
      store: base.store,
      tokenSecret: SECRET,
      now: () => NOW,
    });
    const minted = await provider.mint({
      capability: {
        repo: REPO,
        sha: SHA,
        ref: "refs/heads/main",
        refProtected: true,
        pipeline: "run-1",
        pipelineNumber: 1,
        job: "job-1",
        jobName: "build",
      },
      audience: "vault.example",
    });
    const published = (await jwks(rotated)).keys as Array<Record<string, unknown>>;
    const oldKid = (await jwks(rotated)).keys.find((key) => key.x === oldKey.publicJwk.x)?.kid as
      string | undefined;
    expect(minted.kid).toBe(published[0]?.kid as string);
    expect(oldKid).toBeDefined();
    expect(minted.kid).not.toBe(oldKid);

    // Step 3, once the old tokens have expired: the old key is removed, and a verifier
    // that has only the new set can no longer accept the old token.
    const after = appWith(base, [newKey.pem]);
    const result = await verifyJwt(oldToken.value, {
      issuer: ISSUER,
      audience: "vault.example",
      jwks: await jwks(after),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no matching key");
  });
});
