import { handleAuthorize } from "./authorize";
import { createSigner } from "./crypto";
import { handleDiscovery } from "./discovery";
import { DEFAULT_IDENTITIES } from "./identities";
import { handleLogout, handleToken, handleUserinfo } from "./token";
import type { AuthCode, IdpContext, MockIdp, MockIdpOptions, Session } from "./types";

/** Hostnames the provider will hand a redirect back to, before `IDP_ALLOWED_HOSTS` adds more. */
export const DEFAULT_ALLOWED_ORIGINS = ["localhost", ".localhost", "127.0.0.1", "::1"];

/**
 * `IDP_ALLOWED_HOSTS` (comma-separated) adds hosts to the default loopback set rather than
 * replacing it, for a dev host the defaults do not cover, such as a LAN address or a name
 * like `korrekt.test`. Entries are lowercased because a URL's hostname always is.
 */
function allowedOriginsFromEnv(): string[] {
  return (process.env.IDP_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

export async function startMockIdp(options: MockIdpOptions = {}): Promise<MockIdp> {
  const port = options.port ?? 0;
  const clientId = options.clientId ?? "korrekt";
  const clientSecret = options.clientSecret;
  const identities = options.identities ?? DEFAULT_IDENTITIES;
  const ttl = options.ttlSeconds ?? 15 * 60;
  const allowedOrigins = options.allowedOrigins ?? [
    ...DEFAULT_ALLOWED_ORIGINS,
    ...allowedOriginsFromEnv(),
  ];

  const codes = new Map<string, AuthCode>();
  const sessions = new Map<string, Session>();
  let lastIdToken: string | undefined;
  const state = { issuer: options.issuer ?? "" };

  const signer = await createSigner({
    clientId,
    ttl,
    issuer: () => state.issuer,
    onToken: (token) => {
      lastIdToken = token;
    },
  });

  const ctx: IdpContext = {
    clientId,
    clientSecret,
    identities,
    ttl,
    allowedOrigins,
    codes,
    sessions,
    get issuer() {
      return state.issuer;
    },
    set issuer(value: string) {
      state.issuer = value;
    },
    issueTokens: signer.issueTokens,
    publicJwk: signer.publicJwk,
    kid: signer.kid,
  };

  const server = Bun.serve({
    // Loopback by default: this provider authenticates nobody. A container needs 0.0.0.0
    // to be reachable through the published port.
    hostname: process.env.IDP_BIND ?? "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url);
      if (!ctx.issuer) ctx.issuer = `http://127.0.0.1:${server.port}`;

      return (
        handleDiscovery(ctx, url) ??
        (await handleAuthorize(ctx, url, request)) ??
        (await handleToken(ctx, url, request)) ??
        handleUserinfo(ctx, url, request) ??
        handleLogout(ctx, url, request) ??
        new Response("not found", { status: 404 })
      );
    },
  });

  if (!ctx.issuer) ctx.issuer = `http://127.0.0.1:${server.port}`;

  return {
    url: `http://127.0.0.1:${server.port}`,
    port: server.port ?? port,
    issuer: ctx.issuer,
    clientId,
    lastIdToken: () => lastIdToken,
    stop: () => server.stop(true),
  };
}
