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

export { createWebhookDispatcher } from "./dispatch";
export { isPrivateAddress, privateTargetReason } from "./urls";
export { webhookSignature } from "./payload";
export type {
  WebhookDeliveryInput,
  WebhookDispatcher,
  WebhookDispatcherOptions,
  WebhookEventInput,
} from "./types";
