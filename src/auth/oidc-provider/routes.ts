/** Mounting the discovery, JWKS and token endpoints (0047). */

import type { Context, Hono } from "hono";

import { credentialFromAuthorization } from "../credentials";
import { verifyToken } from "../../enroute/hooks/token";
import { audienceOf, createOidcProvider } from "./provider";
import { OIDC_DISCOVERY_PATH, OIDC_JWKS_PATH, OIDC_TOKEN_PATH } from "./types";
import type { OidcProviderOptions } from "./types";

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
