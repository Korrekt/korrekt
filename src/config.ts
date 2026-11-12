/** Runtime configuration, read once from the environment. */
export const config = {
  port: Number(process.env.PORT ?? 3000),

  /**
   * Exactly the `hooks.endpoint_url` Enroute is configured with.
   *
   * The signature is verified against this string, never against the arriving
   * Host header and path: a proxy rewrites those, and one byte of difference
   * turns every hook into a 401 with no explanation.
   */
  hooksUrl: process.env.ENROUTE_HOOKS_URL ?? "http://app:3000/api/enroute/hooks",

  /** SPKI PEM of the deployment's hook signing key. */
  hookPublicKeyPath:
    process.env.ENROUTE_HOOK_PUBKEY ?? "/keys/hooks-signing-key.pub.pem",

  /**
   * HMAC secret for access tokens (D4). Unset means nobody can authenticate,
   * and every Git request is refused — which is the correct failure.
   */
  tokenSecret: process.env.KORREKT_TOKEN_SECRET,
} as const;
