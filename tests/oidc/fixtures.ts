import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createOidcService, type OidcService } from "../../src/auth/oidc";
import { b64urlEncode, verifyJwt, type JwkSet } from "../../src/auth/jwt";
import { createSealedStore } from "../../src/auth/sealed";
import { createSessionService } from "../../src/auth/session";
import type { ApiDeps, ApiEnv } from "../../src/api/v3/helpers";
import { createJsonlStore } from "../../src/store/store";
import { createWeb } from "../../src/web";

export const NOW = 1_800_000_000;
export const CLIENT_ID = "korrekt-test";
export const enc = new TextEncoder();

export let keys: CryptoKeyPair;
export let publicJwk: Record<string, unknown>;
export let issuer = "";
export let nextNonce = "";

export function setNextNonce(value: string): void {
  nextNonce = value;
}
export let server: ReturnType<typeof Bun.serve>;

export async function sign(
  claims: Record<string, unknown>,
  options: { alg?: string; kid?: string } = {},
) {
  const header = { alg: options.alg ?? "EdDSA", typ: "JWT", kid: options.kid ?? "test-key" };
  const head = b64urlEncode(enc.encode(JSON.stringify(header)));
  const body = b64urlEncode(enc.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign(
    "Ed25519" as never,
    keys.privateKey,
    enc.encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64urlEncode(new Uint8Array(signature))}`;
}

export async function startServer(): Promise<void> {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" } as never, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  publicJwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as Record<string, unknown>;
  publicJwk.kid = "test-key";
  publicJwk.alg = "EdDSA";
  publicJwk.use = "sig";

  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        });
      }
      if (url.pathname === "/jwks") return Response.json({ keys: [publicJwk] });
      if (url.pathname === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        if (form.get("code") !== "good-code") {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const idToken = await sign({
          iss: issuer,
          aud: CLIENT_ID,
          sub: "user-42",
          exp: NOW + 300,
          iat: NOW,
          nonce: nextNonce,
          preferred_username: "octocat",
          name: "Octo Cat",
          email: "octo@example.com",
          groups: ["korrekt:acme:write", "korrekt:acme:read"],
        });
        return Response.json({ access_token: "access", id_token: idToken, token_type: "Bearer" });
      }
      return new Response("not found", { status: 404 });
    },
  });
  issuer = `http://127.0.0.1:${server.port}`;
}

export function stopServer(): void {
  server.stop(true);
}

export function oidc(): OidcService {
  return createOidcService({
    issuer,
    clientId: CLIENT_ID,
    clientSecret: undefined,
    groupsClaim: "groups",
    publicUrl: "http://github.localhost",
    now: () => NOW,
  });
}
