import { createApp } from "./app";
import { publishReload } from "./web/reload";
import { createOidcService } from "./auth/oidc";
import { createSessionService } from "./auth/session";
import type { ApiDeps } from "./api/v3/helpers";
import { config } from "./config";
import { createEnrouteClient } from "./enroute/api/client";
import { createRepositoryRegistry } from "./enroute/api/registry";
import { createPublicKeyLoader } from "./enroute/hooks/keys";
import { SchemaMismatchError, migrate } from "./store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "./store/schema";
import { rqliteDriver, waitForStore } from "./store/sql";
import { createSqlStore } from "./store/sql-store";
import { configuredObjectStore } from "./store/object-store";
import { visibilityOf } from "./store/types";
import { createMergeQueue } from "./policy/merge-queue";
import { createCiPolicyStore } from "./ci/policy";
import { createProposalPolicy } from "./policy/proposals";
import { attachIdentity, createIdentityService, createSqlIdentityStore } from "./identity";
import { createIdentityPublicRouter } from "./api/v3/identity";
import { registerOidcRoutes } from "./auth/oidc-provider";
import { reapAll, retentionFromEnv, runRetention } from "./ci/queue";
import { MIRROR_TICK_SECONDS, runDueMirrors } from "./api/v3/mirror";
import { createPushTrigger } from "./ci/trigger";
import { accessFromClaims } from "./policy/access";
import { parseSmtpUrl } from "./mail/smtp";
import { drainOutbox } from "./mail/outbox";
import { createWebhookDispatcher } from "./webhooks/deliver";
import { log } from "./lib/logger";
import { hostname } from "node:os";

const enroute = createEnrouteClient({ address: config.grpcAddress });
const registry = createRepositoryRegistry(enroute);
const storeDriver = rqliteDriver({ url: config.storeUrl });
// Compose may start this replica while the store is still electing its leader, and a
// rolling restart does the same. Wait; a store that never answers is still fatal.
await waitForStore(storeDriver);
// Migrations run before anything answers a request, and before the store gate is
// asked: `createSqlStore` refuses a schema mismatch, so on a fresh store it would
// refuse the very migration that fixes it.
try {
  const outcome = await migrate({
    driver: storeDriver,
    owner: `${hostname()}-${process.pid}`,
    now: Math.floor(Date.now() / 1000),
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  if (outcome.applied.length > 0) {
    log.info("store migrated", { version: outcome.version, applied: outcome.applied });
  }
} catch (error) {
  log.error("the store could not be migrated; refusing to serve", {
    ...(error instanceof SchemaMismatchError
      ? { expected: error.expected, found: error.found }
      : error instanceof Error
        ? { error: error.message }
        : { error: String(error) }),
  });
  process.exit(1);
}

// Only now may the store be opened: the factory gates on the schema version, so on a
// fresh store it would refuse the migration that makes the version correct.
const objects = configuredObjectStore();
const store = await createSqlStore({
  driver: storeDriver,
  now: () => Math.floor(Date.now() / 1000),
  dataDir: config.dataDir,
  objects,
});
// Best effort, and not on the boot path: an upload says so if the bucket is missing.
void objects.ensure?.();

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

/**
 * What to print as this process's build: a fingerprint of the code it is running.
 *
 * Computed from the files themselves rather than baked in at build time, because the two
 * ways this app runs disagree about where the code lives — an image carries a copy, a
 * development stack mounts the checkout — and a stamp taken from the image would then
 * describe a tree that is no longer the one being served. Hashing what is on disk is the
 * same value in both cases, and it is the value that answers "is this page stale?".
 */
async function buildStamp(): Promise<string> {
  const files: string[] = [];
  for (const pattern of ["src/**/*", "docs/**/*"]) {
    for await (const path of new Bun.Glob(pattern).scan({ cwd: process.cwd() })) {
      files.push(path);
    }
  }

  // The same construction as this shell one-liner, byte for byte, so the two numbers can
  // be compared instead of merely believed:
  //
  //     find src docs -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
  //
  // Sorted, because a directory listing is not ordered and the point is that one tree
  // gives one number.
  const lines: string[] = [];
  for (const path of files.sort()) {
    const digest = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(path).arrayBuffer())
      .digest("hex");
    lines.push(`${digest}  ${path}\n`);
  }
  return new Bun.CryptoHasher("sha256").update(lines.join("")).digest("hex").slice(0, 12);
}

// The stamp is refreshed on a timer rather than once: a value computed at boot described
// the tree the process started from, so editing a template left `/healthz` reporting code
// that was no longer running — the opposite of what the number is for.
//
// In development the same loop is the hot reload (0066): a change is published to every open
// tab, which compares the stamp with the one it was rendered from and reloads itself. The
// interval is shorter there because the point is to see an edit while you are still looking
// at the page.
const liveReload = process.env.KORREKT_LIVE_RELOAD === "1";
let build = await buildStamp();
const refreshBuild = () => {
  buildStamp()
    .then((next) => {
      if (next === build) return;
      build = next;
      if (liveReload) publishReload(next);
    })
    .catch(() => {
      // A filesystem that cannot be read leaves the last good value in place.
    });
};
setInterval(refreshBuild, liveReload ? 1_000 : 5_000).unref?.();

export const app = createApp({
  ...(config.instance ? { instance: config.instance } : {}),
  build: () => build,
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

/**
 * Retention (D7). A timer beside the mail drain, not a request path: a pruner that throws
 * into a push turns housekeeping into a failed push. The interval is coarse — an hour — so
 * the pass costs nothing measurable and the data volume grows with what is being used, not
 * with everything that has been.
 */
const retention = retentionFromEnv();
const retentionTimer = setInterval(
  () => void runRetention(store, now(), retention),
  retention.intervalSeconds * 1000,
);
retentionTimer.unref?.();

/**
 * The reaper (D41). A timer for the same reason retention has one: `reapExpired` was only
 * reached from the lease route, so a job nobody leased aged only while a worker was
 * polling. A queue that nobody polls must still expire, or a required check blocks a merge
 * forever with no explanation anywhere.
 */
const reaperTimer = setInterval(
  () => void reapAll(store, { now: now(), publicUrl: config.publicUrl }),
  60_000,
);
reaperTimer.unref?.();

/**
 * Pull mirroring (D44). The writer's timer, one pass at a time: a fetch is a network call
 * that can outlast the interval, and two of them against one repository would race over the
 * same refs.
 */
let mirroring = false;
const mirrorTimer = setInterval(() => {
  if (mirroring) return;
  mirroring = true;
  runDueMirrors({ enroute, store, now })
    .catch((error: unknown) => {
      log.warn("mirror pass failed", { error });
    })
    .finally(() => {
      mirroring = false;
    });
}, MIRROR_TICK_SECONDS * 1000);
mirrorTimer.unref?.();

/**
 * The mail drain (D37). A timer, not a request path: a route must never wait for a relay.
 * Overlapping drains would send the same queued record twice, so the guard is explicit —
 * there is one writer (D7), but a drain is asynchronous and can outlast the interval.
 */
let draining = false;
const mailTimer =
  smtp && config.mailInterval > 0
    ? setInterval(() => {
        if (draining) return;
        draining = true;
        drainOutbox({ store, config: smtp, now }, 20)
          .catch((error: unknown) => {
            log.warn("mail drain failed", { error });
          })
          .finally(() => {
            draining = false;
          });
      }, config.mailInterval * 1000)
    : undefined;
mailTimer?.unref?.();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (mailTimer) clearInterval(mailTimer);
    clearInterval(retentionTimer);
    clearInterval(reaperTimer);
    clearInterval(mirrorTimer);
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
  fetch: app.fetch,
  idleTimeout: 60,
};

log.info("listening", { port: config.port });
