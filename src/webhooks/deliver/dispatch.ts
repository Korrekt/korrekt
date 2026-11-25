import { leasesOf } from "../../delivery/lease";
import { log } from "../../lib/logger";
import type { WebhookRecord } from "../../store/types";
import {
  createWebhookQueue,
  type WebhookDrainResult,
  type WebhookJob,
  type WebhookQueue,
} from "../queue";
import {
  createMirrorCredentialBox,
  createWebhookSecretBox,
  type WebhookSecretBox,
} from "../secrets";
import { payloadFor, type DeliveryContext } from "./context";
import { perform } from "./perform";
import type {
  WebhookDeliveryInput,
  WebhookDispatcher,
  WebhookDispatcherOptions,
  WebhookEventInput,
} from "./types";
import { privateTargetReason } from "./urls";

export function createWebhookDispatcher(options: WebhookDispatcherOptions): WebhookDispatcher {
  const store = options.store;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const fetchImpl = options.fetch ?? fetch;
  const secrets: WebhookSecretBox = createWebhookSecretBox(options.secretKey);
  const mirrorSecrets: WebhookSecretBox = createMirrorCredentialBox(options.secretKey);
  const ctx: DeliveryContext = {
    store,
    publicUrl: options.publicUrl,
    now,
    fetch: fetchImpl,
    allowPrivate: options.allowPrivate,
    secrets,
  };

  const leases = options.leases ?? leasesOf(store);
  const queue: WebhookQueue | undefined = leases
    ? createWebhookQueue({
        store,
        leases,
        deliver: (job) =>
          perform(ctx, {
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
    const repositoryBody = await payloadFor(ctx, input);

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
      const groupBody = await payloadFor(ctx, { ...input, group: owner });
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
          void perform(ctx, {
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

    deliver: (input) => perform(ctx, input),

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
