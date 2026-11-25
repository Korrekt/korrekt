import type {
  Store,
  WebhookRecord,
  WebhookDeliveryRecord,
  Actor,
  LeaseQueue,
} from "../../store/types";
import type { WebhookDrainResult, WebhookQueue } from "../queue";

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
