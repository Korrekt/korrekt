/**
 * OpenID Connect authorization-code flow with PKCE.
 *
 * Korrekt is the relying party only: it never stores a password, and an OIDC
 * identity becomes a normal Korrekt session. The issuer is the sole source of
 * truth for the JWKS, which is discovered from the configured issuer rather
 * than from anything in the token.
 */

import {
  b64urlEncode,
  createJwksFetcher,
  verifyJwt,
  type JwkSet,
} from "./jwt";

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  token_endpoint_auth_methods_supported?: string[];
}

export interface OidcIdentity {
  sub: string;
  login: string;
  name?: string;
  email?: string;
  groups: string[];
}

export interface OidcFlowInput {
  state: string;
  nonce: string;
  verifier: string;
}

export interface OidcService {
  readonly enabled: boolean;
  readonly redirectUri: string;
  authorizationUrl(input: OidcFlowInput): Promise<string>;
  exchangeCode(input: { code: string; verifier: string }): Promise<string>;
  verifyIdToken(idToken: string, nonce: string): Promise<OidcIdentity | undefined>;
}

export interface OidcOptions {
  issuer: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
  groupsClaim: string;
  publicUrl: string;
  now?: () => number;
  fetch?: typeof fetch;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function randomUrlSafe(bytes = 32): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function createPkce(): Promise<Pkce> {
  const verifier = randomUrlSafe(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64urlEncode(new Uint8Array(digest)) };
}

function stringClaim(claims: Record<string, unknown>, name: string): string | undefined {
  const value = claims[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function groupsClaim(claims: Record<string, unknown>, claim: string): string[] {
  const value = claims[claim];
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string" && entry !== "");
  }
  if (typeof value === "string") {
    return value.split(/\s+/).filter((entry) => entry !== "");
  }
  return [];
}

export function createOidcService(options: OidcOptions): OidcService {
  const enabled = Boolean(options.issuer && options.clientId);
  const issuer = options.issuer ?? "";
  const clientId = options.clientId ?? "";
  const redirectUri = `${options.publicUrl.replace(/\/+$/, "")}/login/callback`;
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetch ?? fetch;
  let discovery: { at: number; value: OidcDiscovery } | undefined;
  let jwks: (() => Promise<JwkSet>) | undefined;

  async function discover(): Promise<OidcDiscovery> {
    if (!enabled) throw new Error("oidc is not configured");
    if (discovery && now() - discovery.at < 10 * 60 * 1000) return discovery.value;

    const url = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const response = await fetchImpl(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`oidc discovery failed: ${response.status}`);

    const body = (await response.json()) as Partial<OidcDiscovery>;
    if (
      typeof body.issuer !== "string" ||
      typeof body.authorization_endpoint !== "string" ||
      typeof body.token_endpoint !== "string" ||
      typeof body.jwks_uri !== "string"
    ) {
      throw new Error("oidc discovery is incomplete");
    }
    // A discovery document for a different issuer is a mix-up attack.
    if (body.issuer !== issuer) throw new Error("oidc issuer mismatch");

    const value: OidcDiscovery = {
      issuer: body.issuer,
      authorization_endpoint: body.authorization_endpoint,
      token_endpoint: body.token_endpoint,
      jwks_uri: body.jwks_uri,
      token_endpoint_auth_methods_supported: body.token_endpoint_auth_methods_supported,
    };
    discovery = { at: now(), value };
    jwks = createJwksFetcher(value.jwks_uri, { fetch: fetchImpl, now });
    return value;
  }

  return {
    enabled,
    redirectUri,

    async authorizationUrl(input) {
      const doc = await discover();
      const url = new URL(doc.authorization_endpoint);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", clientId);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", "openid profile email");
      url.searchParams.set("state", input.state);
      url.searchParams.set("nonce", input.nonce);
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(input.verifier),
      );
      url.searchParams.set("code_challenge", b64urlEncode(new Uint8Array(digest)));
      url.searchParams.set("code_challenge_method", "S256");
      return url.toString();
    },

    async exchangeCode(input) {
      const doc = await discover();
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: input.verifier,
      });

      const headers: Record<string, string> = {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      };
      const methods = doc.token_endpoint_auth_methods_supported ?? [];
      if (options.clientSecret) {
        if (methods.includes("client_secret_basic") && !methods.includes("client_secret_post")) {
          headers.authorization = `Basic ${btoa(`${clientId}:${options.clientSecret}`)}`;
        } else {
          body.set("client_secret", options.clientSecret);
        }
      }

      const response = await fetchImpl(doc.token_endpoint, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`oidc token exchange failed: ${response.status}`);

      const payload = (await response.json()) as { id_token?: unknown };
      if (typeof payload.id_token !== "string" || payload.id_token === "") {
        throw new Error("oidc token response had no id_token");
      }
      return payload.id_token;
    },

    async verifyIdToken(idToken, nonce) {
      const doc = await discover();
      if (!jwks) jwks = createJwksFetcher(doc.jwks_uri, { fetch: fetchImpl, now });

      const result = await verifyJwt(idToken, {
        issuer: doc.issuer,
        audience: clientId,
        jwks,
        now: now(),
        nonce,
      });
      if (!result.ok) return undefined;

      const claims = result.claims as Record<string, unknown>;
      const sub = stringClaim(claims, "sub");
      if (!sub) return undefined;

      const email = stringClaim(claims, "email");
      const preferred = stringClaim(claims, "preferred_username");
      const name = stringClaim(claims, "name");
      const login = preferred ?? (email ? email.split("@")[0] : undefined) ?? name ?? sub;

      return {
        sub,
        login,
        name,
        email,
        groups: groupsClaim(claims, options.groupsClaim),
      };
    },
  };
}
