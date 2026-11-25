/** Webhooks and their deliveries, for a repository and for a group (0025). */

import type { Versioned } from "./core";

export interface WebhookRecord extends Versioned {
  url: string;
  events: string[];
  active: boolean;
  /** AES-GCM ciphertext; the plaintext secret is never stored. */
  secretCiphertext: string;
  createdAt: number;
  updatedAt: number;
  lastStatus?: number;
  lastDeliveredAt?: number;
}

/**
 * A webhook set on a group rather than on one repository: it receives the events of every
 * repository the group owns. Stored globally because it has no single repository scope.
 */
export interface GroupWebhookRecord extends WebhookRecord {
  group: string;
}

export interface GroupWebhookDeliveryRecord extends WebhookDeliveryRecord {
  group: string;
}

export interface WebhookDeliveryRecord extends Versioned {
  webhookId: string;
  event: string;
  action?: string;
  /** 0 means the request never produced an HTTP response. */
  status: number;
  ok: boolean;
  durationMs: number;
  /** JSON payload that was sent, bounded when recorded. */
  requestBody: string;
  responseBody: string;
  error?: string;
  redeliveryOf?: string;
  /** The stable delivery GUID shared by every attempt of one queued delivery. */
  deliveryId?: string;
  /** 1-based attempt number; absent for a single direct delivery. */
  attempt?: number;
  /**
   * A refusal retrying cannot fix: an SSRF rejection, an invalid URL, an undecryptable
   * secret, or a 4xx that is not 408/429. The queue stops instead of spending its cap on
   * a request the receiver has already answered.
   */
  permanent?: boolean;
  createdAt: number;
}
