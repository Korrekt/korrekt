/**
 * Korrekt as an OIDC identity provider for CI jobs (0047).
 *
 * A job needs to authenticate to a vault, a cloud provider or another service. The
 * alternative to OIDC is one long-lived secret per service, stored somewhere and rotated by
 * hand. Instead Korrekt publishes discovery and a JWKS, and mints a token for one job with
 * an audience the job chooses and claims a policy can bind to: repository, ref, whether
 * that ref was protected, commit, environment and the job.
 *
 * Anyone who can read the JWKS verifies a token offline, which is the point: the relying
 * party needs no call back to Korrekt. Build provenance attestations are deferred (0047);
 * nothing here depends on them.
 *
 * ## Signing key and rotation
 *
 * The key comes from `KORREKT_OIDC_SIGNING_KEY` (PKCS#8 PEM, Ed25519). Only the *first*
 * key in `signingKeys` signs; every key in the list is published in the JWKS. That is the
 * whole rotation procedure:
 *
 *   1. Generate a new key and set `KORREKT_OIDC_SIGNING_KEY` to it, leaving the old one in
 *      `KORREKT_OIDC_SIGNING_KEY_PREVIOUS`. Deploy. `signingKeys` is `[new, old]`, so new
 *      tokens carry the new `kid` and the old `kid` is still verifiable.
 *   2. Wait at least the maximum token lifetime (`MAX_JOB_TOKEN_TTL_SECONDS`, one hour). A
 *      verifier that cached the JWKS now has both keys and every token minted under the old
 *      key has expired.
 *   3. Remove the previous key and deploy again.
 *
 * **Never remove a key before step 2.** A relying party that fetched the JWKS while only
 * the new key was published cannot verify the old tokens, and an offline verifier has no
 * way to discover that it should retry.
 *
 * A `kid` is the RFC 7638 thumbprint of the public key, so it changes when the key changes
 * and a verifier can select the right entry without guessing from `alg`.
 */

import type { Context, Hono } from "hono";

import { credentialFromAuthorization } from "./credentials";
import { b64urlEncode } from "./jwt";
import { verifyToken, type JobCapabilityClaim } from "../enroute/hooks/token";
import type { Store } from "../store/types";

export const OIDC_DISCOVERY_PATH = "/.well-known/openid-configuration";
export const OIDC_JWKS_PATH = "/.well-known/jwks.json";
export const OIDC_TOKEN_PATH = "/.well-known/ci/token";

/** Five minutes: enough for a job to use the token, short enough that a leak is not one. */
export const DEFAULT_JOB_TOKEN_TTL_SECONDS = 5 * 60;
export const MAX_JOB_TOKEN_TTL_SECONDS = 60 * 60;
const MIN_JOB_TOKEN_TTL_SECONDS = 60;

export interface OidcProviderOptions {
  /** The issuer identifier: the deployment's public URL, or a dedicated name for it. */
  issuer: string;
  /** PKCS#8 PEMs, Ed25519. The first signs; all are published. See the header for rotation. */
  signingKeys: string[];
  store: Store;
  tokenSecret: string | undefined;
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  now: () => number;
  tokenTtlSeconds?: number;
}

export interface MintedJobToken {
  token: string;
  kid: string;
  expiresAt: number;
  claims: Record<string, unknown>;
}

export interface OidcProvider {
  readonly enabled: boolean;
  readonly issuer: string;
  discovery(): Promise<Record<string, unknown>>;
  jwks(): Promise<{ keys: Record<string, unknown>[] }>;
  mint(input: {
    capability: JobCapabilityClaim;
    audience: string;
    environment?: string;
  }): Promise<MintedJobToken>;
}

interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: Record<string, unknown>;
}

const encoder = new TextEncoder();

function pemToBytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  if (body === "") throw new Error("the signing key is empty");
  return Uint8Array.fromBase64(body);
}

/** RFC 7638: the thumbprint of an OKP public key is over `{crv,kty,x}` with no others. */
async function thumbprint(jwk: Record<string, unknown>): Promise<string> {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonical));
  return b64urlEncode(new Uint8Array(digest));
}

async function loadKeys(pems: string[]): Promise<SigningKey[]> {
  const keys: SigningKey[] = [];
  const seen = new Set<string>();

  for (const pem of pems) {
    if (pem.trim() === "") continue;
    const privateKey = await crypto.subtle.importKey(
      "pkcs8" as never,
      pemToBytes(pem) as never,
      { name: "Ed25519" } as never,
      true,
      ["sign"] as never,
    );
    const exported = (await crypto.subtle.exportKey("jwk", privateKey)) as Record<string, unknown>;
    if (exported.kty !== "OKP" || exported.crv !== "Ed25519" || typeof exported.x !== "string") {
      throw new Error("the OIDC signing key is not an Ed25519 key");
    }
    const kid = await thumbprint(exported);
    if (seen.has(kid)) continue;
    seen.add(kid);
    keys.push({
      kid,
      privateKey,
      // Only the public members go into the JWKS; `d` never leaves this process.
      publicJwk: {
        kty: "OKP",
        crv: "Ed25519",
        x: exported.x,
        use: "sig",
        alg: "EdDSA",
        kid,
      },
    });
  }

  return keys;
}

function clampTtl(seconds: number | undefined): number {
  const wanted = seconds ?? DEFAULT_JOB_TOKEN_TTL_SECONDS;
  return Math.min(
    MAX_JOB_TOKEN_TTL_SECONDS,
    Math.max(MIN_JOB_TOKEN_TTL_SECONDS, Math.floor(wanted)),
  );
}

function audienceOf(value: string): string {
  return value.trim();
}

/** GitHub's subject shape, so a policy written against GitHub's claims ports unchanged. */
export function jobSubject(capability: JobCapabilityClaim, environment?: string): string {
  const base = `repo:${capability.repo}:ref:${capability.ref}`;
  return environment ? `${base}:environment:${environment}` : base;
}

function jsonPart(value: unknown): string {
  return b64urlEncode(encoder.encode(JSON.stringify(value)));
}

export function createOidcProvider(options: OidcProviderOptions): OidcProvider {
  const issuer = options.issuer.replace(/\/+$/, "");
  const ttl = clampTtl(options.tokenTtlSeconds);
  // A key that cannot be imported is a 503 at the endpoints, not a crash at boot: the
  // instance has other work to do, and "I cannot check" answers more usefully than a
  // process that never started.
  const keys = loadKeys(options.signingKeys).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

  return {
    enabled: issuer !== "" && options.signingKeys.some((pem) => pem.trim() !== ""),
    issuer,

    async discovery() {
      const base = issuer;
      return {
        issuer: base,
        jwks_uri: `${base}${OIDC_JWKS_PATH}`,
        token_endpoint: `${base}${OIDC_TOKEN_PATH}`,
        // There is no browser authorization endpoint: the only grant is a job exchanging
        // its capability for a token. The shape is GitHub's own workload-identity document.
        response_types_supported: ["id_token"],
        grant_types_supported: ["urn:ietf:params:oauth:grant-type:token-exchange"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["EdDSA"],
        scopes_supported: ["openid"],
        token_endpoint_auth_methods_supported: ["bearer"],
        claims_supported: [
          "iss",
          "aud",
          "sub",
          "exp",
          "iat",
          "nbf",
          "jti",
          "repository",
          "repository_owner",
          "ref",
          "ref_protected",
          "sha",
          "environment",
          "pipeline",
          "pipeline_number",
          "job",
          "job_id",
        ],
      };
    },

    async jwks() {
      const loaded = await keys;
      if (!loaded.ok) throw loaded.error;
      return { keys: loaded.value.map((key) => key.publicJwk) };
    },

    async mint(input) {
      const loaded = await keys;
      if (!loaded.ok) throw loaded.error;
      const active = loaded.value[0];
      if (!active) throw new Error("no OIDC signing key is configured");

      const now = options.now();
      const { capability } = input;
      const claims: Record<string, unknown> = {
        iss: issuer,
        aud: input.audience,
        sub: jobSubject(capability, input.environment),
        exp: now + ttl,
        iat: now,
        nbf: now,
        jti: crypto.randomUUID(),
        repository: capability.repo,
        repository_owner: capability.repo.split("/")[0],
        ref: capability.ref,
        ref_protected: capability.refProtected,
        sha: capability.sha,
        pipeline: capability.pipeline,
        pipeline_number: capability.pipelineNumber,
        job: capability.jobName,
        job_id: capability.job,
        ...(input.environment ? { environment: input.environment } : {}),
      };

      const signingInput = `${jsonPart({ alg: "EdDSA", typ: "JWT", kid: active.kid })}.${jsonPart(
        claims,
      )}`;
      const signature = await crypto.subtle.sign(
        { name: "Ed25519" } as never,
        active.privateKey,
        encoder.encode(signingInput),
      );

      return {
        token: `${signingInput}.${b64urlEncode(new Uint8Array(signature))}`,
        kid: active.kid,
        expiresAt: now + ttl,
        claims,
      };
    },
  };
}

function badRequest(message: string, status = 400): Response {
  return Response.json(
    { error: "invalid_request", error_description: message },
    {
      status,
      headers: { "cache-control": "no-store" },
    },
  );
}

async function readMintRequest(c: Context): Promise<{ audience?: string; environment?: string }> {
  if (c.req.method === "GET") {
    const environment = (c.req.query("environment") ?? "").trim();
    return {
      audience: c.req.query("audience"),
      ...(environment ? { environment } : {}),
    };
  }

  const contentType = c.req.header("content-type") ?? "";
  if (!contentType.includes("application/json")) return {};
  try {
    const body = (await c.req.json()) as unknown;
    if (typeof body !== "object" || body === null) return {};
    const value = body as { audience?: unknown; environment?: unknown };
    return {
      ...(typeof value.audience === "string" ? { audience: value.audience } : {}),
      ...(typeof value.environment === "string" && value.environment.trim() !== ""
        ? { environment: value.environment.trim() }
        : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Mounts the provider. `issuer` must be the URL a relying party will fetch: the value in
 * the discovery document is checked against the URL it was fetched from, so a deployment
 * behind a proxy that rewrites the host publishes the rewritten name, not the internal one.
 */
export function registerOidcRoutes(app: Hono, options: OidcProviderOptions): void {
  const provider = createOidcProvider(options);

  const unavailable = (description: string) =>
    Response.json(
      { error: "temporarily_unavailable", error_description: description },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  const notConfigured = () =>
    unavailable(
      "This instance has no OIDC signing key configured; KORREKT_OIDC_SIGNING_KEY is required.",
    );

  app.get(OIDC_DISCOVERY_PATH, async (c) => {
    if (!provider.enabled) return notConfigured();
    return c.json(await provider.discovery(), 200, { "cache-control": "public, max-age=300" });
  });

  app.get(OIDC_JWKS_PATH, async (c) => {
    if (!provider.enabled) return notConfigured();
    try {
      return c.json(await provider.jwks(), 200, { "cache-control": "public, max-age=300" });
    } catch {
      return notConfigured();
    }
  });

  const mint = async (c: Context) => {
    if (!provider.enabled) return notConfigured();
    if (!options.tokenSecret) {
      // No secret means no capability can be verified, so no job can be trusted. 503 is
      // "I cannot check", distinct from 401 "you are not who you say".
      return unavailable(
        "This instance has no token secret, so no job capability can be verified.",
      );
    }

    const presented = credentialFromAuthorization(c.req.header("authorization"));
    if (!presented) {
      return Response.json(
        { error: "invalid_token", error_description: "A job capability is required." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    const result = await verifyToken(presented, options.tokenSecret, options.now(), {
      isRevoked: options.isRevoked,
    });
    if (!result.ok || !result.claims.capability) {
      return Response.json(
        { error: "invalid_token", error_description: "A job capability is required." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    const capability = result.claims.capability;

    // The capability names the job; the record must still agree. A completed job cannot
    // keep minting identities just because its credential has a few seconds left.
    const job = await options.store.repo(capability.repo).jobs.get(capability.job);
    if (!job || job.status !== "running") {
      return Response.json(
        { error: "access_denied", error_description: "This job is not running." },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }
    if (job.sha !== capability.sha || job.ref !== capability.ref) {
      return Response.json(
        {
          error: "access_denied",
          error_description: "The capability no longer describes this job.",
        },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }

    const request = await readMintRequest(c);
    const audience = audienceOf(request.audience ?? "");
    if (audience === "" || audience.length > 512) {
      return badRequest("An audience is required, and must be at most 512 characters.");
    }
    const environment = request.environment;
    if (environment !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(environment)) {
      return badRequest("environment must be 1–64 characters of [A-Za-z0-9._-].");
    }

    const minted = await provider.mint({
      capability,
      audience,
      ...(environment ? { environment } : {}),
    });
    return Response.json(
      {
        value: minted.token,
        token: minted.token,
        token_type: "Bearer",
        expires_in: minted.expiresAt - options.now(),
        expires_at: new Date(minted.expiresAt * 1000).toISOString(),
        kid: minted.kid,
        claims: minted.claims,
      },
      { headers: { "cache-control": "no-store" } },
    );
  };

  app.get(OIDC_TOKEN_PATH, mint);
  app.post(OIDC_TOKEN_PATH, mint);
}
