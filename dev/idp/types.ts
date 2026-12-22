import type { MockIdentity } from "./identities";

export interface AuthCode {
  code: string;
  redirectUri: string;
  clientId: string;
  nonce?: string;
  codeChallenge?: string;
  identity: MockIdentity;
  expiresAt: number;
}

export interface Session {
  id: string;
  identity: MockIdentity;
  idToken: string;
  expiresAt: number;
}

export interface MockIdpOptions {
  port?: number;
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  identities?: MockIdentity[];
  /** Set by tests that assert the code exchange; left empty otherwise. */
  ttlSeconds?: number;
  /**
   * Hosts a redirect may point at, on any port and on http or https. An entry is a hostname
   * (`localhost`, `127.0.0.1`, `::1`) or a leading-dot suffix (`.localhost`). Defaults to
   * loopback and `.localhost`, plus anything `IDP_ALLOWED_HOSTS` names.
   */
  allowedOrigins?: string[];
}

export interface MockIdp {
  url: string;
  port: number;
  issuer: string;
  clientId: string;
  /** The last ID token issued, so a test can assert on its claims. */
  lastIdToken(): string | undefined;
  stop(): void;
}

/**
 * What the route handlers share. The provider is one closure in the original; the context
 * keeps the same mutable state (`issuer` is only known once the server has a port) across
 * the files the handler set is split into.
 */
export interface IdpContext {
  clientId: string;
  clientSecret: string | undefined;
  identities: MockIdentity[];
  ttl: number;
  allowedOrigins: string[];
  codes: Map<string, AuthCode>;
  sessions: Map<string, Session>;
  issuer: string;
  issueTokens(
    identity: MockIdentity,
    nonce: string | undefined,
    includeRefresh: boolean,
  ): Promise<{ idToken: string; accessToken: string; refreshToken?: string }>;
  publicJwk: Record<string, unknown>;
  kid: string;
}
