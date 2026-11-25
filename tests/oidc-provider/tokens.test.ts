import { afterEach, describe, expect, test } from "bun:test";
import { MAX_JOB_TOKEN_TTL_SECONDS, OIDC_TOKEN_PATH } from "../../src/auth/oidc-provider";
import { verifyJwt } from "../../src/auth/jwt";
import { NOW, ISSUER, REPO, cleanup, personToken, harness, jwks, mintRequest } from "./fixtures";

afterEach(cleanup);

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
