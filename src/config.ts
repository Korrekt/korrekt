/** Runtime configuration, read once from the environment. */
const publicUrl = process.env.KORREKT_PUBLIC_URL ?? "http://github.localhost";

export const config = {
  port: Number(process.env.PORT ?? 3000),

  /**
   * Where the HTTP listener binds.
   *
   * The single image sets loopback, so a published port is the proxy's and nothing
   * else's; development leaves the default, because a container network has to reach it.
   */
  bind: process.env.KORREKT_BIND ?? "0.0.0.0",

  /**
   * Exactly the `hooks.endpoint_url` Enroute is configured with.
   *
   * The signature is verified against this string, never against the arriving
   * Host header and path: a proxy rewrites those, and one byte of difference
   * turns every hook into a 401 with no explanation.
   */
  hooksUrl: process.env.ENROUTE_HOOKS_URL ?? "http://app:3000/api/enroute/hooks",

  /** SPKI PEM of the deployment's hook signing key. */
  hookPublicKeyPath: process.env.ENROUTE_HOOK_PUBKEY ?? "/keys/hooks-signing-key.pub.pem",

  /**
   * HMAC secret for signed machine credentials: runner tokens and CI job capabilities
   * (D43, 0046). Personal access tokens are registry rows and do not use it (0067), so
   * rotating this does not sign a person out. Unset means no signed credential can be
   * issued or verified.
   */
  tokenSecret: process.env.KORREKT_TOKEN_SECRET,

  /** Enroute's gRPC listener. Never published, never authenticated (D2, D16). */
  grpcAddress: process.env.ENROUTE_GRPC ?? "enroute:50051",

  /**
   * Enroute's Git listener as this process reaches it, on the private network.
   *
   * It has to be an address Enroute can dial and this process can name: not `publicUrl`,
   * which is the proxy the browser uses and which `*.localhost` resolves to loopback from
   * inside a container. Nothing dials it since 0049 removed the fork copy; it stays because
   * `compose.yaml` and the operator documentation name the setting.
   */
  gitUrl: process.env.KORREKT_GIT_URL ?? "http://enroute:8080",

  /** The store (0007). rqlite's HTTP endpoint, on the compose network only. */
  storeUrl: process.env.KORREKT_STORE_URL ?? "http://rqlite:4001",

  /** Where review state and assets live (D7, D28). */
  dataDir: process.env.KORREKT_DATA_DIR ?? "data",

  /** The largest release asset accepted, before it is streamed to the bucket. */
  maxAssetBytes: Number(process.env.KORREKT_MAX_ASSET_BYTES ?? String(2 * 1024 * 1024 * 1024)),

  /**
   * Korrekt's own bucket (0024), so no replica holds file state. Unset means the data
   * volume is used instead, which is the single-node shape and the pre-0024 behaviour.
   */
  s3: {
    endpoint: process.env.KORREKT_S3_ENDPOINT,
    bucket: process.env.KORREKT_S3_BUCKET,
    region: process.env.KORREKT_S3_REGION ?? "us-east-1",
    accessKey: process.env.KORREKT_S3_ACCESS_KEY,
    secretKey: process.env.KORREKT_S3_SECRET_KEY,
    prefix: process.env.KORREKT_S3_PREFIX ?? "",
    /** Path-style is the norm for a self-hosted backend; AWS prefers virtual-host. */
    forcePathStyle: process.env.KORREKT_S3_PATH_STYLE !== "0",
  },

  /**
   * The browser-visible base URL. Used for cookies, clone URLs and links in
   * rendered pages; never for verifying a hook (D12).
   */
  publicUrl,

  /**
   * The host `gh` uses for REST and GraphQL. On `github.localhost` it is
   * `api.github.localhost`; production usually has one hostname for both.
   */
  apiHost: process.env.KORREKT_API_HOST ?? "api.github.localhost",

  /** AES key material for the session cookie (D3). Derived at use, not stored. */
  sessionSecret: process.env.KORREKT_SESSION_SECRET,

  oidc: {
    issuer: process.env.KORREKT_OIDC_ISSUER,
    clientId: process.env.KORREKT_OIDC_CLIENT_ID,
    clientSecret: process.env.KORREKT_OIDC_CLIENT_SECRET,
    groupsClaim: process.env.KORREKT_OIDC_GROUPS_CLAIM ?? "groups",
    /**
     * Where this process fetches discovery, token and keys when the issuer's hostname is
     * not resolvable from here (a container next to its IdP, typically). The issuer in the
     * document must still match `KORREKT_OIDC_ISSUER`.
     */
    internalUrl: process.env.KORREKT_OIDC_INTERNAL_URL,
  },

  /**
   * Korrekt as an OIDC provider for CI jobs (0047).
   *
   * The issuer is the name a relying party fetches; it defaults to the deployment's public
   * URL. `signingKey` is a PKCS#8 Ed25519 PEM and it *signs*; `previousSigningKey` is still
   * published in the JWKS so tokens minted before a rotation keep verifying. Rotate by
   * moving the old key to `previousSigningKey`, deploying, waiting an hour, then clearing
   * it — never by replacing a key in place (see src/auth/oidc-provider/).
   */
  oidcProvider: {
    issuer: process.env.KORREKT_OIDC_PROVIDER_ISSUER ?? publicUrl,
    signingKey: process.env.KORREKT_OIDC_SIGNING_KEY,
    previousSigningKey: process.env.KORREKT_OIDC_SIGNING_KEY_PREVIOUS,
  },

  /**
   * Allow provider avatar URLs on private addresses. Development only: the compose IdP
   * is reachable as `idp:3000`, which is exactly what the guard exists to refuse.
   */
  avatarAllowPrivate: process.env.KORREKT_AVATAR_ALLOW_PRIVATE === "1",

  /**
   * Names this process in `/healthz`. A multiple-replica deployment needs to be able to
   * say *which* replica answered without reading container labels; the compose HA
   * override sets it, and an unset value simply leaves the field out.
   */
  instance: process.env.KORREKT_INSTANCE,

  /** The GHES version the API claims to be (D23). */
  ghesVersion: "3.13.0",

  /** Opt-in tests that need a real Enroute container. */
  integration: process.env.KORREKT_INTEGRATION === "1",

  /**
   * Webhooks may reach private addresses only when the operator says so. The
   * default refuses loopback and link-local targets, which is the SSRF case
   * worth closing by default.
   */
  webhookAllowPrivate: process.env.KORREKT_WEBHOOK_ALLOW_PRIVATE === "1",

  /** Set only to recover a deliberately inspected corrupt tail. */
  allowCorruptTail: process.env.KORREKT_ALLOW_CORRUPT_TAIL === "1",

  /**
   * The relay notification email goes through (D37), e.g.
   * `smtp://user:pass@relay.example:587`. Unset means email is off entirely: nothing is
   * queued, and no page offers to turn it on.
   */
  smtpUrl: process.env.KORREKT_SMTP_URL,

  /** How often the queue is drained, in seconds. Zero disables the timer. */
  mailInterval: Number(process.env.KORREKT_MAIL_INTERVAL ?? "15"),
} as const;
