/**
 * The durable webhook queue (0025).
 *
 * `emit` used to be fire-and-forget: one request, no retry, and a receiver that was down
 * for a minute lost the event. The queue keeps the same shape at the call site — an event
 * still never blocks the mutation that caused it — but each delivery is a `leases` row, so
 * a delivery survives a restart and a second replica cannot send it twice.
 *
 * The lease doubles as the retry clock. After a failed attempt the row is not released; it
 * is renewed with a TTL equal to the backoff, so `claim` cannot take it until that time has
 * passed even though the same owner still looks like the holder. That needs no column the
 * schema does not already have, and an expired lease is exactly what a dead replica leaves
 * behind, so the same path reaps crashes and schedules retries.
 */

import { log } from "../lib/logger";
import { metrics } from "../lib/metrics";
import type {
  Actor,
  GroupWebhookRecord,
  LeaseEntry,
  LeaseQueue,
  Store,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../store/types";
import {
  DEFAULT_BASE_DELAY_SECONDS,
  DEFAULT_LEASE_SECONDS,
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_MAX_DELAY_SECONDS,
  backoffSeconds,
  leaseOwner,
} from "../delivery/lease";

export const WEBHOOK_LEASE_KIND = "webhook";

/** Exactly what is needed to reconstruct one delivery after a restart. */
export interface WebhookJob {
  deliveryId: string;
  repo: string;
  group?: string;
  webhookId: string;
  event: string;
  action?: string;
  actor?: Actor;
  data?: Record<string, unknown>;
  rawBody?: string;
  redeliveryOf?: string;
}

export interface WebhookAttemptInput extends WebhookJob {
  webhook: WebhookRecord;
  attempt: number;
}

export interface WebhookQueueDeps {
  store: Store;
  leases: LeaseQueue;
  /** The dispatcher's one attempt, which also writes the delivery log. */
  deliver: (input: WebhookAttemptInput) => Promise<WebhookDeliveryRecord>;
  now: () => number;
  owner?: string;
  maxAttempts?: number;
  baseDelaySeconds?: number;
  maxDelaySeconds?: number;
  leaseSeconds?: number;
}

export interface WebhookDrainResult {
  delivered: number;
  retried: number;
  failed: number;
  dropped: number;
}

export interface WebhookQueue {
  enqueue(job: WebhookJob): Promise<LeaseEntry>;
  drain(limit?: number): Promise<WebhookDrainResult>;
  /** Clears expired owners. Claiming tolerates them anyway; this keeps logs legible. */
  reap(): Promise<number>;
}

/**
 * Retry only what could succeed later: no response at all, a 5xx, or the two 4xx codes
 * that mean "not now". A 3xx is a permanent misconfiguration (redirects are never
 * followed, so it would redirect again) and the rest of the 4xx range is the receiver
 * saying the request itself is wrong.
 */
export function retryableDelivery(record: WebhookDeliveryRecord): boolean {
  if (record.ok) return false;
  if (record.permanent === true) return false;
  if (record.status === 0) return true;
  if (record.status === 408 || record.status === 429) return true;
  return record.status >= 500;
}

async function loadHook(
  store: Store,
  job: WebhookJob,
): Promise<GroupWebhookRecord | WebhookRecord | undefined> {
  if (job.group) {
    const hook = await store.groupWebhooks.get(job.webhookId);
    return hook?.group === job.group ? hook : undefined;
  }
  return store.repo(job.repo).webhooks.get(job.webhookId);
}

export function createWebhookQueue(deps: WebhookQueueDeps): WebhookQueue {
  const owner = deps.owner ?? leaseOwner("webhook");
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelay = deps.baseDelaySeconds ?? DEFAULT_BASE_DELAY_SECONDS;
  const maxDelay = deps.maxDelaySeconds ?? DEFAULT_MAX_DELAY_SECONDS;
  const leaseSeconds = deps.leaseSeconds ?? DEFAULT_LEASE_SECONDS;

  async function enqueue(job: WebhookJob): Promise<LeaseEntry> {
    return deps.leases.enqueue({
      kind: WEBHOOK_LEASE_KIND,
      scope: job.repo,
      payload: JSON.stringify(job),
      state: "queued",
      now: deps.now(),
    });
  }

  async function finish(row: LeaseEntry, state: string): Promise<void> {
    const released = await deps.leases.release(row.id, owner, { state, now: deps.now() });
    if (!released) {
      // The lease expired while the attempt ran, and another replica may hold it by now.
      // Log rather than retry the release: a second release could close somebody else's row.
      log.warn("webhook lease expired before it could be settled", {
        lease: row.id,
        state,
      });
    }
  }

  async function settleFailure(
    row: LeaseEntry,
    record: WebhookDeliveryRecord | undefined,
    error?: unknown,
  ): Promise<"retried" | "failed"> {
    const permanent =
      record !== undefined ? !retryableDelivery(record) : false;
    const exhausted = row.attempts >= maxAttempts;

    if (permanent || exhausted) {
      await finish(row, "failed");
      metrics.increment("korrekt_webhook_deliveries_failed_total");
      log.warn("webhook delivery gave up", {
        repo: row.scope,
        delivery: record?.deliveryId ?? row.id,
        status: record?.status ?? 0,
        attempts: row.attempts,
        ...(record?.error ? { error: record.error } : {}),
        ...(error instanceof Error ? { error: error.message } : {}),
      });
      return "failed";
    }

    // Not released: the future `lease_expires_at` is the backoff. A claim ignores an
    // unexpired lease, so no other replica can pick this row up early.
    const delay = backoffSeconds(row.attempts, baseDelay, maxDelay);
    await deps.leases.renew(row.id, owner, {
      now: deps.now(),
      ttlSeconds: delay,
    });
    metrics.increment("korrekt_webhook_deliveries_retried_total");
    return "retried";
  }

  async function attempt(row: LeaseEntry): Promise<"delivered" | "retried" | "failed" | "dropped"> {
    let job: WebhookJob;
    try {
      job = JSON.parse(row.payload) as WebhookJob;
    } catch {
      log.error("webhook queue row is not readable", { lease: row.id });
      await finish(row, "failed");
      return "failed";
    }

    // A row that was already attempted the maximum number of times before its owner
    // disappeared still costs one claim; settle it rather than exceeding the cap.
    if (row.attempts > maxAttempts) {
      await finish(row, "failed");
      return "failed";
    }

    const webhook = await loadHook(deps.store, job);
    if (!webhook || !webhook.active) {
      // A deleted or paused hook is not a delivery failure, and retrying it would grow a
      // queue nobody can ever drain.
      await finish(row, "dropped");
      return "dropped";
    }

    let record: WebhookDeliveryRecord | undefined;
    try {
      record = await deps.deliver({ ...job, webhook, attempt: row.attempts });
    } catch (error) {
      // The dispatcher records its own failures; a throw here is the store or the clock.
      return await settleFailure(row, undefined, error);
    }

    if (record.ok) {
      await finish(row, "done");
      metrics.increment("korrekt_webhook_deliveries_sent_total");
      return "delivered";
    }
    return await settleFailure(row, record);
  }

  async function drain(limit = 10): Promise<WebhookDrainResult> {
    const result: WebhookDrainResult = { delivered: 0, retried: 0, failed: 0, dropped: 0 };

    // Return leases whose owner stopped renewing before claiming, so a crashed replica's
    // row is claimable on this pass instead of waiting for an operator to notice it.
    try {
      await deps.leases.reap({ kind: WEBHOOK_LEASE_KIND, now: deps.now() });
    } catch (error) {
      log.warn("webhook lease reaping failed", { error });
    }

    for (let processed = 0; processed < limit; processed += 1) {
      const row = await deps.leases.claim({
        kind: WEBHOOK_LEASE_KIND,
        owner,
        now: deps.now(),
        ttlSeconds: leaseSeconds,
      });
      if (!row) break;

      const outcome = await attempt(row);
      if (outcome === "delivered") result.delivered += 1;
      else if (outcome === "retried") result.retried += 1;
      else if (outcome === "failed") result.failed += 1;
      else result.dropped += 1;
    }

    return result;
  }

  async function reap(): Promise<number> {
    return deps.leases.reap({ kind: WEBHOOK_LEASE_KIND, now: deps.now() });
  }

  return { enqueue, drain, reap };
}
