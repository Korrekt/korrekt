import { createApp } from "./app";
import { createOidcService } from "./auth/oidc";
import { createSessionService } from "./auth/session";
import type { ApiDeps } from "./api/v3/helpers";
import { config } from "./config";
import { createPublicKeyLoader } from "./enroute/hooks/keys";
import { visibilityOf } from "./store/types";
import { createMergeQueue } from "./policy/merge-queue";
import { createCiPolicyStore } from "./ci/policy";
import { createProposalPolicy } from "./policy/proposals";
import { attachIdentity, createIdentityService, createSqlIdentityStore } from "./identity";
import { createIdentityPublicRouter } from "./api/v3/identity";
import { registerOidcRoutes } from "./auth/oidc-provider";
import { createPushTrigger } from "./ci/trigger";
import { accessFromClaims } from "./policy/access";
import { parseSmtpUrl } from "./mail/smtp";
import { createWebhookDispatcher } from "./webhooks/deliver";
import { log } from "./lib/logger";
import { enroute, registry, store, storeDriver } from "./boot/store";
import { startBuildStamp } from "./boot/stamp";
import { startTimers } from "./boot/timers";

// The first load runs in the background. Until it succeeds, `authorize` fails
// closed with a 500 rather than calling every repository missing (D10).
registry.start();

const publicHost = new URL(config.publicUrl).hostname;
const apiBaseUrl =
  config.apiHost.toLowerCase() !== publicHost.toLowerCase()
    ? `${new URL(config.publicUrl).protocol}//${config.apiHost}`
    : `${config.publicUrl}/api/v3`;

const now = () => Math.floor(Date.now() / 1000);

// Identity (0003, 0074): passkeys, providers and one-time codes. The service reads and
// writes its own tables through the same driver, so any replica can answer any step.
const identity = createIdentityService({
  store,
  identity: createSqlIdentityStore(storeDriver),
  now,
  publicUrl: config.publicUrl,
});
attachIdentity(store, identity);
// The environment's single provider keeps working as one row among however many an
// operator adds (0003).
await identity.ensureLegacyProvider({
  issuer: config.oidc.issuer,
  clientId: config.oidc.clientId,
  clientSecret: config.oidc.clientSecret,
  groupsClaim: config.oidc.groupsClaim,
  internalUrl: config.oidc.internalUrl,
});
const isRevoked = (jti: string) => store.revocations.has(jti);
const session = createSessionService({
  secret: config.sessionSecret,
  publicUrl: config.publicUrl,
  // Idle and absolute lifetimes are an admin setting; the default is 7/30 days.
  lifetime: () => identity.sessionLifetime(),
  // A session and an access token share one revocation list (D24), so "sign out
  // everywhere" and "revoke this token" are the same operation.
  isRevoked,
});
const oidc = createOidcService({
  issuer: config.oidc.issuer,
  clientId: config.oidc.clientId,
  clientSecret: config.oidc.clientSecret,
  groupsClaim: config.oidc.groupsClaim,
  internalUrl: config.oidc.internalUrl,
  publicUrl: config.publicUrl,
  now,
});
const smtp = parseSmtpUrl(config.smtpUrl);
const webhooks = createWebhookDispatcher({
  store,
  publicUrl: config.publicUrl,
  secretKey: config.sessionSecret,
  allowPrivate: config.webhookAllowPrivate,
  now,
});

const apiDeps: ApiDeps = {
  enroute,
  store,
  registry,
  publicUrl: config.publicUrl,
  apiBaseUrl,
  ghesVersion: config.ghesVersion,
  // With an identity provider, a new group defers to it — creating a group must not
  // quietly change who administers it. Without one, Korrekt is the identity authority,
  // so the roster is the only thing that can grant access (D36).
  membershipDefault: oidc.enabled ? "idp" : "korrekt",
  // Without a relay nothing is queued: a queue that can never drain is a growing log.
  ...(smtp ? { mailFrom: smtp.from } : {}),
  tokenSecret: config.tokenSecret,
  now,
  allowPrivateAvatars: config.avatarAllowPrivate,
  isRevoked,
  tokens: store.tokens,
  usage: store.usage,
  session,
  webhooks,
  // The store's own view of itself, reduced to the three numbers an operator asks
  // about: who leads, how far it has applied, and how far the log goes.
  storeStatus: async () => {
    const response = await fetch(`${config.storeUrl}/status`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error(`the store answered ${response.status}`);
    const body = (await response.json()) as {
      store?: {
        leader?: { addr?: string };
        raft?: { state?: string; applied_index?: number; last_log_index?: number };
      };
    };
    return {
      leader: body.store?.leader?.addr ?? null,
      state: body.store?.raft?.state ?? null,
      applied_index: body.store?.raft?.applied_index ?? null,
      last_log_index: body.store?.raft?.last_log_index ?? null,
    };
  },
};
// The store-backed CI push policy (0046) and the approval rule set (0032) share the one
// driver: replicas are interchangeable, so policy cannot live in a process.
const ciPolicies = createCiPolicyStore({ driver: storeDriver, now });
const mergeQueue = createMergeQueue({ deps: apiDeps });
const pushTrigger = createPushTrigger(apiDeps);
apiDeps.mergeQueue = mergeQueue;

const liveReload = process.env.KORREKT_LIVE_RELOAD === "1";
const stamp = await startBuildStamp({ liveReload });

export const app = createApp({
  ...(config.instance ? { instance: config.instance } : {}),
  build: stamp.build,
  liveReload,
  hooksUrl: config.hooksUrl,
  getHookPublicKey: createPublicKeyLoader(config.hookPublicKeyPath),
  now,
  authorize: {
    tokenSecret: config.tokenSecret,
    repoExists: (repoKey) => registry.has(repoKey),
    registryReady: () => registry.ready(),
    isRevoked,
    tokens: store.tokens,
    isPublic: async (repoKey) => {
      const meta = await store.repositories.get(repoKey);
      return meta !== undefined && visibilityOf(meta) === "public";
    },
    // Only a pull mirror is read-only to clients. A push mirror is ours to write and
    // somebody else's to receive; refusing client pushes there would be wrong.
    mirrorUpstream: async (repoKey) => {
      const mirror = (await store.repositories.get(repoKey))?.mirror;
      if (!mirror) return undefined;
      return mirror.direction === "push" ? undefined : mirror.upstream;
    },
    // Outside contributions are on unless a repository turned them off (0052).
    acceptsContributions: async (repoKey) =>
      (await store.repositories.get(repoKey))?.acceptOutsideContributions !== false,
    accessFor: (claims) => accessFromClaims(store, claims),
  },
  policy: {
    protections: (repoKey) => store.repo(repoKey).protections.list(),
    defaultBranch: async (repoKey) => (await store.repositories.get(repoKey))?.defaultBranch,
    publicUrl: config.publicUrl,
    // Absent policy means CI may push nothing: a capability still reaches pre_receive,
    // and is refused there rather than being trusted.
    ciPushPolicy: (repoKey) => ciPolicies.get(repoKey),
    // Unwired, readers would be refused: the policy fails closed on purpose.
    proposals: createProposalPolicy({ store, enroute, publicUrl: config.publicUrl }),
  },
  api: {
    deps: apiDeps,
    apiHost: config.apiHost,
    publicUrl: config.publicUrl,
  },
  webhooks,
  // A push starts the pipeline committed in that push, if there is one (D39).
  onPush: (input) => void pushTrigger(input),
  readiness: () => ({
    ready: registry.ready() && !store.corruption(),
    details: {
      registry: registry.ready(),
      repositories: registry.keys().length,
      corruption: store.corruption() ?? null,
    },
  }),
  web: {
    deps: apiDeps,
    session,
    sessionSecret: config.sessionSecret,
    oidc,
    tokenSecret: config.tokenSecret,
    publicUrl: config.publicUrl,
    now,
  },
});

// Job identity tokens (0047): discovery and JWKS are public by design — a third party
// verifies a token offline against them. Both keys are published so a rotation does not
// invalidate tokens minted minutes earlier.
// The unauthenticated half of identity: passkey ceremonies, email sign-in, recovery and
// the OIDC start/callback. It lives under /auth so no API route is reachable without a
// credential.
app.route("/auth", createIdentityPublicRouter(apiDeps));

registerOidcRoutes(app, {
  issuer: config.oidcProvider.issuer,
  signingKeys: [config.oidcProvider.signingKey, config.oidcProvider.previousSigningKey].filter(
    (key): key is string => typeof key === "string" && key.trim() !== "",
  ),
  store,
  tokenSecret: config.tokenSecret,
  isRevoked,
  now,
});

void mergeQueue.start();

const timers = startTimers({ store, now, enroute, smtp });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    timers.stop();
    mergeQueue.stop();
    registry.stop();
    enroute.close();
    void store.close();
    process.exit(0);
  });
}

/**
 * Bun runs this default export directly. No framework CLI, so no `--bun`
 * prefix footgun (D15).
 *
 * `idleTimeout` is raised from Bun's 10s default because Enroute allows a hook
 * up to `hooks.timeout` (10s by default) before it fails the Git request; a
 * server-side timeout at the same second would turn a slow hook into a mystery.
 */
export default {
  port: config.port,
  hostname: config.bind,
  fetch: app.fetch,
  idleTimeout: 60,
};

log.info("listening", { port: config.port, bind: config.bind });
