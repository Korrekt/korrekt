/** The provider itself: discovery, the JWKS and minting one job's token (0047). */

import { b64urlEncode } from "../jwt";
import { encoder, loadKeys } from "./keys";
import {
  DEFAULT_JOB_TOKEN_TTL_SECONDS,
  MAX_JOB_TOKEN_TTL_SECONDS,
  MIN_JOB_TOKEN_TTL_SECONDS,
  OIDC_JWKS_PATH,
  OIDC_TOKEN_PATH,
} from "./types";
import type { MintedJobToken, OidcProvider, OidcProviderOptions } from "./types";
import type { JobCapabilityClaim } from "../../enroute/hooks/token";

function clampTtl(seconds: number | undefined): number {
  const wanted = seconds ?? DEFAULT_JOB_TOKEN_TTL_SECONDS;
  return Math.min(
    MAX_JOB_TOKEN_TTL_SECONDS,
    Math.max(MIN_JOB_TOKEN_TTL_SECONDS, Math.floor(wanted)),
  );
}

export function audienceOf(value: string): string {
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
