/** The paths, lifetimes and shapes of Korrekt's OIDC issuer (0047). */

import type { JobCapabilityClaim } from "../../enroute/hooks/token";
import type { Store } from "../../store/types";

export const OIDC_DISCOVERY_PATH = "/.well-known/openid-configuration";
export const OIDC_JWKS_PATH = "/.well-known/jwks.json";
export const OIDC_TOKEN_PATH = "/.well-known/ci/token";

/** Five minutes: enough for a job to use the token, short enough that a leak is not one. */
export const DEFAULT_JOB_TOKEN_TTL_SECONDS = 5 * 60;
export const MAX_JOB_TOKEN_TTL_SECONDS = 60 * 60;
export const MIN_JOB_TOKEN_TTL_SECONDS = 60;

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
