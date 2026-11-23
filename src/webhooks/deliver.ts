/**
 * Webhook fan-out and delivery.
 *
 * Delivery never happens on the request that caused it: a slow subscriber must not slow
 * down a push or an issue edit. Where the store offers leases, `emit` enqueues a durable
 * row and a worker drains it with retries (0025); without them — the JSONL store tests use
 * — it falls back to one best-effort attempt. Either way every attempt is recorded, so a
 * failure can be inspected and replayed.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import type {
  Actor,
  LeaseQueue,
  RepositoryMeta,
  Store,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../store/types";
import { visibilityOf } from "../store/types";
import {
  createMirrorCredentialBox,
  createWebhookSecretBox,
  type WebhookSecretBox,
} from "./secrets";
import {
  createWebhookQueue,
  type WebhookDrainResult,
  type WebhookJob,
  type WebhookQueue,
} from "./queue";
import { leasesOf } from "../delivery/lease";
import { log } from "../lib/logger";

const MAX_RESPONSE_BYTES = 4000;
const MAX_REQUEST_CHARS = 20_000;
const DELIVERIES_PER_HOOK = 50;
const USER_AGENT = "Korrekt/0.1";

export interface WebhookEventInput {
  repo: string;
  event: string;
  action?: string;
  actor?: Actor;
  data?: Record<string, unknown>;
  /** Used by redelivery to send exactly the bytes that were sent before. */
  rawBody?: string;
  redeliveryOf?: string;
  /** Stable GUID across retries; generated for a direct delivery that does not have one. */
  deliveryId?: string;
  /** 1-based attempt number when this delivery came from the queue. */
  attempt?: number;
}

export interface WebhookDeliveryInput extends WebhookEventInput {
  webhook: WebhookRecord;
  /** Set when this hook belongs to a group rather than to the repository itself. */
  group?: string;
}

export interface WebhookDispatcher {
  emit(input: WebhookEventInput): void;
  deliver(input: WebhookDeliveryInput): Promise<WebhookDeliveryRecord>;
  /** Validates a URL for creation and delivery. Returns an error message. */
  validateUrl(raw: string): Promise<string | undefined>;
  /** Encrypts a signing secret, or undefined when no key is configured. */
  sealSecret(plaintext: string): Promise<string | undefined>;
  /** Encrypts a push-mirror credential (D44), or undefined when no key is configured. */
  sealMirrorCredential(plaintext: string): Promise<string | undefined>;
  openMirrorCredential(ciphertext: string): Promise<string | undefined>;
  /** The durable queue, present only when the store offers leases (0025). */
  readonly queue?: WebhookQueue;
  /** One worker pass. A no-op when the store has no leases. */
  drain(limit?: number): Promise<WebhookDrainResult>;
}

export interface WebhookDispatcherOptions {
  store: Store;
  publicUrl: string;
  /** Key material for encrypting signing secrets; absent means no secret storage. */
  secretKey: string | undefined;
  allowPrivate: boolean;
  /**
   * Unix seconds, like every other clock in the store. Delivery records are rendered with
   * `iso()`, which assumes seconds; a millisecond clock here put the delivery log in the
   * year 58857.
   */
  now?: () => number;
  fetch?: typeof fetch;
  /**
   * The store's lease table. Normally discovered from the store; injectable so a test can
   * drive the queue without a SQL store.
   */
  leases?: LeaseQueue;
  /** Attempts before a delivery is abandoned. Six is about half an hour of backoff. */
  maxAttempts?: number;
  baseDelaySeconds?: number;
  maxDelaySeconds?: number;
  leaseSeconds?: number;
  /**
   * How often the worker runs when the store has leases. Defaults to 15 seconds, which is
   * also the shortest backoff: a delivery attempted now is retried on the next pass rather
   * than waiting for another event to wake the queue. `0` disables the timer (tests).
   */
  queueIntervalSeconds?: number;
  /** Overrides the replica identity in lease rows; tests use it to model two replicas. */
  queueOwner?: string;
}

function hashId(value: string): number {
  const hex = new Bun.CryptoHasher("sha256").update(value).digest("hex");
  return Number.parseInt(hex.slice(0, 8), 16) % 2_000_000_000;
}

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function repositoryJson(publicUrl: string, meta: RepositoryMeta) {
  const [owner = "", name = meta.key] = meta.key.split("/");
  return {
    id: hashId(meta.key),
    node_id: `R_${hashId(meta.key)}`,
    name,
    full_name: meta.key,
    private: visibilityOf(meta) !== "public",
    visibility: visibilityOf(meta),
    owner: {
      login: owner,
      id: hashId(`user:${owner}`),
      node_id: `U_${hashId(`user:${owner}`)}`,
      type: "User",
      html_url: `${publicUrl}/${owner}`,
    },
    html_url: `${publicUrl}/${meta.key}`,
    description: meta.description || null,
    default_branch: meta.defaultBranch,
    archived: meta.archived,
    created_at: iso(meta.createdAt),
    updated_at: iso(meta.updatedAt),
    pushed_at: iso(meta.updatedAt),
  };
}

function organizationJson(publicUrl: string, group: string) {
  return {
    login: group,
    id: hashId(`group:${group}`),
    node_id: `O_${hashId(`group:${group}`)}`,
    url: `${publicUrl}/api/v3/orgs/${group}`,
    html_url: `${publicUrl}/groups/${group}`,
    description: null,
  };
}

function senderJson(actor: Actor | undefined) {
  if (!actor) return undefined;
  return {
    login: actor.login,
    id: hashId(`user:${actor.login}`),
    node_id: `U_${hashId(`user:${actor.login}`)}`,
    type: "User",
    html_url: undefined,
  };
}

export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split(".").map(Number);
    const [a = 0, b = 0] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(lower)) return true;
    if (lower.startsWith("ff")) return true;
    if (lower.startsWith("::ffff:")) return isPrivateAddress(lower.slice("::ffff:".length));
    return false;
  }
  return false;
}

/**
 * Refuse targets that would let a repository owner probe the host network.
 * DNS is resolved here to catch a name that points at a private address; the
 * request itself resolves again, so this is a guard, not a hard guarantee.
 */
export async function privateTargetReason(
  url: URL,
  allowPrivate: boolean,
): Promise<string | undefined> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "webhook URL must be http or https";
  }
  if (url.username || url.password) return "webhook URL must not contain credentials";
  if (allowPrivate) return undefined;

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return "webhook URL points at a private address";
  }
  if (isPrivateAddress(host)) return "webhook URL points at a private address";

  if (isIP(host) === 0) {
    try {
      const addresses = await lookup(host, { all: true, verbatim: true });
      if (addresses.some((entry) => isPrivateAddress(entry.address))) {
        return "webhook URL resolves to a private address";
      }
    } catch {
      return "webhook host could not be resolved";
    }
  }
  return undefined;
}

export function webhookSignature(secret: string, body: string): string {
  const digest = new Bun.CryptoHasher("sha256", secret).update(body).digest("hex");
  return `sha256=${digest}`;
}

export function createWebhookDispatcher(options: WebhookDispatcherOptions): WebhookDispatcher {
  const store = options.store;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const fetchImpl = options.fetch ?? fetch;
  const secrets: WebhookSecretBox = createWebhookSecretBox(options.secretKey);
  const mirrorSecrets: WebhookSecretBox = createMirrorCredentialBox(options.secretKey);

  /**
   * Where a hook's deliveries and status live. A repository hook is scoped to its
   * repository; a group hook has no single repository, so it lives globally and every
   * delivery carries the group it belongs to.
   */
  function scopeFor(repo: string, group?: string) {
    if (!group) {
      const scoped = store.repo(repo);
      return {
        hooks: scoped.webhooks,
        deliveries: scoped.webhookDeliveries,
        targetType: "repository",
        targetId: hashId(repo),
        wrap: (record: WebhookDeliveryRecord) =>
          record as WebhookDeliveryRecord & { group?: string },
      };
    }
    return {
      hooks: store.groupWebhooks,
      deliveries: store.groupWebhookDeliveries,
      targetType: "organization",
      targetId: hashId(`group:${group}`),
      wrap: (record: WebhookDeliveryRecord) =>
        ({ ...record, group }) as WebhookDeliveryRecord & { group?: string },
    };
  }

  async function recordDelivery(
    repo: string,
    record: WebhookDeliveryRecord,
    group?: string,
  ): Promise<void> {
    const scope = scopeFor(repo, group);
    try {
      await scope.deliveries.put(scope.wrap(record), 0);
    } catch (error) {
      log.warn("could not record webhook delivery", { error });
      return;
    }

    const stale = (await scope.deliveries.list())
      .filter((entry) => entry.webhookId === record.webhookId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(DELIVERIES_PER_HOOK);
    for (const entry of stale) {
      try {
        await scope.deliveries.delete(entry.id, entry.version);
      } catch {
        // A concurrent prune already removed it.
      }
    }
  }

  async function rememberStatus(
    repo: string,
    webhookId: string,
    status: number,
    at: number,
    group?: string,
  ): Promise<void> {
    const scope = scopeFor(repo, group);
    const current = await scope.hooks.get(webhookId);
    if (!current) return;
    try {
      await scope.hooks.put(
        {
          ...current,
          lastStatus: status,
          lastDeliveredAt: at,
          version: current.version + 1,
        },
        current.version,
      );
    } catch (error) {
      log.warn("could not update webhook status", { error });
    }
  }

  /**
   * The bytes one event sends. Built once, before the delivery is queued, so every retry
   * sends exactly what the first attempt sent: a receiver that deduplicates on
   * `x-github-delivery` must not see a different body under the same GUID because the
   * repository's description changed between attempts.
   */
  async function payloadFor(input: WebhookEventInput & { group?: string }): Promise<string> {
    if (input.rawBody !== undefined) return input.rawBody;
    const repoMeta = await store.repositories.get(input.repo);
    if (!repoMeta) throw new Error(`unknown repository ${input.repo}`);

    const payload: Record<string, unknown> = {
      ...(input.action ? { action: input.action } : {}),
      ...(input.data ?? {}),
      repository: repositoryJson(options.publicUrl, repoMeta),
      // A group hook sees the same event, and the group is what it was installed for.
      ...(input.group ? { organization: organizationJson(options.publicUrl, input.group) } : {}),
    };
    const sender = senderJson(input.actor);
    if (sender) payload.sender = sender;
    return JSON.stringify(payload);
  }

  async function perform(input: WebhookDeliveryInput): Promise<WebhookDeliveryRecord> {
    const { repo, webhook, group, event, action, actor, data, rawBody, redeliveryOf, attempt } =
      input;
    const scope = scopeFor(repo, group);
    // The GUID is stable across retries, so a receiver can deduplicate; the record id is
    // per attempt, because the delivery log is a list of attempts and versions do not
    // rewrite history here.
    const deliveryId = input.deliveryId ?? crypto.randomUUID();
    const recordId = attempt === undefined ? deliveryId : `${deliveryId}-${attempt}`;
    const audit = {
      ...(attempt !== undefined ? { deliveryId, attempt } : {}),
    };
    const at = now();
    const body = await payloadFor({
      repo,
      event,
      ...(group ? { group } : {}),
      ...(action ? { action } : {}),
      ...(actor ? { actor } : {}),
      ...(data ? { data } : {}),
      ...(rawBody !== undefined ? { rawBody } : {}),
    });

    let secret: string | undefined;
    if (webhook.secretCiphertext !== "") {
      secret = await secrets.open(webhook.secretCiphertext);
      if (secret === undefined) {
        const failed: WebhookDeliveryRecord = {
          id: recordId,
          webhookId: webhook.id,
          event,
          ...(action ? { action } : {}),
          status: 0,
          ok: false,
          durationMs: 0,
          requestBody: body.slice(0, MAX_REQUEST_CHARS),
          responseBody: "",
          error: "signing secret could not be decrypted",
          ...(redeliveryOf ? { redeliveryOf } : {}),
          permanent: true,
          ...audit,
          createdAt: at,
          version: 1,
        };
        await recordDelivery(repo, failed, group);
        await rememberStatus(repo, webhook.id, 0, at, group);
        return failed;
      }
    }

    let url: URL;
    try {
      url = new URL(webhook.url);
    } catch {
      const failed: WebhookDeliveryRecord = {
        id: recordId,
        webhookId: webhook.id,
        event,
        ...(action ? { action } : {}),
        status: 0,
        ok: false,
        durationMs: 0,
        requestBody: body.slice(0, MAX_REQUEST_CHARS),
        responseBody: "",
        error: "webhook URL is invalid",
        ...(redeliveryOf ? { redeliveryOf } : {}),
        permanent: true,
        ...audit,
        createdAt: at,
        version: 1,
      };
      await recordDelivery(repo, failed, group);
      return failed;
    }

    const refusal = await privateTargetReason(url, options.allowPrivate);
    if (refusal) {
      const failed: WebhookDeliveryRecord = {
        id: recordId,
        webhookId: webhook.id,
        event,
        ...(action ? { action } : {}),
        status: 0,
        ok: false,
        durationMs: 0,
        requestBody: body.slice(0, MAX_REQUEST_CHARS),
        responseBody: "",
        error: refusal,
        ...(redeliveryOf ? { redeliveryOf } : {}),
        permanent: true,
        ...audit,
        createdAt: at,
        version: 1,
      };
      await recordDelivery(repo, failed, group);
      await rememberStatus(repo, webhook.id, 0, at, group);
      return failed;
    }

    const headers: Record<string, string> = {
      accept: "*/*",
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-github-hook-id": webhook.id,
      "x-github-hook-installation-target-id": String(scope.targetId),
      "x-github-hook-installation-target-type": scope.targetType,
    };
    if (secret !== undefined) headers["x-hub-signature-256"] = webhookSignature(secret, body);

    const started = performance.now();
    let status = 0;
    let responseBody = "";
    let error: string | undefined;
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
      responseBody = (await response.text()).slice(0, MAX_RESPONSE_BYTES);
      if (status >= 300 && status < 400) error = "webhook endpoint redirected";
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "delivery failed";
    }

    const completedAt = now();
    const record: WebhookDeliveryRecord = {
      id: recordId,
      webhookId: webhook.id,
      event,
      ...(action ? { action } : {}),
      status,
      ok: status >= 200 && status < 300,
      durationMs: Math.max(0, Math.round(performance.now() - started)),
      requestBody: body.slice(0, MAX_REQUEST_CHARS),
      responseBody,
      ...(error ? { error } : {}),
      ...(redeliveryOf ? { redeliveryOf } : {}),
      ...audit,
      createdAt: completedAt,
      version: 1,
    };
    await recordDelivery(repo, record, group);
    await rememberStatus(repo, webhook.id, status, completedAt, group);
    return record;
  }

  const leases = options.leases ?? leasesOf(store);
  const queue: WebhookQueue | undefined = leases
    ? createWebhookQueue({
        store,
        leases,
        deliver: (job) =>
          perform({
            repo: job.repo,
            ...(job.group ? { group: job.group } : {}),
            webhook: job.webhook,
            event: job.event,
            ...(job.action ? { action: job.action } : {}),
            ...(job.actor ? { actor: job.actor } : {}),
            ...(job.data ? { data: job.data } : {}),
            ...(job.rawBody !== undefined ? { rawBody: job.rawBody } : {}),
            ...(job.redeliveryOf ? { redeliveryOf: job.redeliveryOf } : {}),
            deliveryId: job.deliveryId,
            attempt: job.attempt,
          }),
        now,
        ...(options.queueOwner ? { owner: options.queueOwner } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
        ...(options.baseDelaySeconds !== undefined
          ? { baseDelaySeconds: options.baseDelaySeconds }
          : {}),
        ...(options.maxDelaySeconds !== undefined
          ? { maxDelaySeconds: options.maxDelaySeconds }
          : {}),
        ...(options.leaseSeconds !== undefined ? { leaseSeconds: options.leaseSeconds } : {}),
      })
    : undefined;

  let draining: Promise<WebhookDrainResult> | undefined;
  function drain(limit = 10): Promise<WebhookDrainResult> {
    if (!queue) return Promise.resolve({ delivered: 0, retried: 0, failed: 0, dropped: 0 });
    // One drain at a time per process. The lease is what makes two *replicas* safe; this
    // stops one replica from spending its own attempts racing itself.
    if (draining) return draining;
    draining = queue.drain(limit).finally(() => {
      draining = undefined;
    });
    return draining;
  }

  const interval = options.queueIntervalSeconds ?? 15;
  if (queue && interval > 0) {
    const timer = setInterval(() => {
      void drain().catch((error: unknown) => {
        log.warn("webhook queue pass failed", { error });
      });
    }, interval * 1000);
    timer.unref?.();
  }

  /** Jobs for every hook that wants this event, repository hooks first. */
  async function fanout(input: WebhookEventInput): Promise<WebhookJob[]> {
    const wants = (hook: WebhookRecord) =>
      hook.active && (hook.events.includes("*") || hook.events.includes(input.event));

    // The body is fixed here, before the row exists: a retry must send the bytes the first
    // attempt signed, not a fresh rendering of whatever the repository says later.
    const repositoryBody = await payloadFor(input);

    const jobs: WebhookJob[] = [];
    for (const webhook of await store.repo(input.repo).webhooks.list()) {
      if (!wants(webhook)) continue;
      jobs.push({
        deliveryId: crypto.randomUUID(),
        repo: input.repo,
        webhookId: webhook.id,
        event: input.event,
        rawBody: repositoryBody,
        ...(input.action ? { action: input.action } : {}),
        ...(input.actor ? { actor: input.actor } : {}),
        ...(input.data ? { data: input.data } : {}),
        ...(input.redeliveryOf ? { redeliveryOf: input.redeliveryOf } : {}),
      });
    }

    // A group hook receives every event from the repositories the group owns.
    const owner = input.repo.split("/")[0]?.toLowerCase() ?? "";
    const groupHooks = (await store.groupWebhooks.list()).filter(
      (hook) => hook.group === owner && wants(hook),
    );
    if (groupHooks.length > 0) {
      const groupBody = await payloadFor({ ...input, group: owner });
      for (const hook of groupHooks) {
        jobs.push({
          deliveryId: crypto.randomUUID(),
          repo: input.repo,
          group: owner,
          webhookId: hook.id,
          event: input.event,
          rawBody: groupBody,
          ...(input.action ? { action: input.action } : {}),
          ...(input.actor ? { actor: input.actor } : {}),
          ...(input.data ? { data: input.data } : {}),
          ...(input.redeliveryOf ? { redeliveryOf: input.redeliveryOf } : {}),
        });
      }
    }
    return jobs;
  }

  const dispatcher: WebhookDispatcher = {
    emit(input) {
      // Deliberately returns before anything is written or sent: `emit` sits on the
      // request path for a push, and a queue write is not something a push should wait for.
      void (async () => {
        const jobs = await fanout(input);
        if (queue) {
          for (const job of jobs) {
            try {
              await queue.enqueue(job);
            } catch (error) {
              // The event already happened; losing the queue row is logged rather than
              // turned into a failed push or issue edit.
              log.warn("could not queue webhook delivery", { repo: job.repo, error });
            }
          }
          void drain().catch((error: unknown) => {
            log.warn("webhook queue pass failed", { error });
          });
          return;
        }

        for (const job of jobs) {
          const webhook = job.group
            ? await store.groupWebhooks.get(job.webhookId)
            : await store.repo(job.repo).webhooks.get(job.webhookId);
          if (!webhook) continue;
          void perform({
            repo: job.repo,
            ...(job.group ? { group: job.group } : {}),
            webhook,
            event: job.event,
            ...(job.action ? { action: job.action } : {}),
            ...(job.actor ? { actor: job.actor } : {}),
            ...(job.data ? { data: job.data } : {}),
            ...(job.rawBody !== undefined ? { rawBody: job.rawBody } : {}),
            ...(job.redeliveryOf ? { redeliveryOf: job.redeliveryOf } : {}),
            deliveryId: job.deliveryId,
          }).catch((error) => {
            log.warn("webhook delivery failed", { webhook: job.webhookId, error });
          });
        }
      })().catch((error: unknown) => {
        log.warn("webhook fan-out failed", { repo: input.repo, error });
      });
    },

    deliver: perform,

    async validateUrl(raw) {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return "webhook URL is invalid";
      }
      if (url.toString().length > 2048) return "webhook URL is too long";
      return privateTargetReason(url, options.allowPrivate);
    },

    async sealSecret(plaintext) {
      if (!secrets.enabled) return undefined;
      return secrets.seal(plaintext);
    },

    async sealMirrorCredential(plaintext) {
      if (!mirrorSecrets.enabled) return undefined;
      return mirrorSecrets.seal(plaintext);
    },

    async openMirrorCredential(ciphertext) {
      if (!mirrorSecrets.enabled) return undefined;
      return mirrorSecrets.open(ciphertext);
    },

    ...(queue ? { queue } : {}),
    drain,
  };

  return dispatcher;
}
