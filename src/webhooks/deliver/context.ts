import { log } from "../../lib/logger";
import type { Store, WebhookDeliveryRecord } from "../../store/types";
import type { WebhookSecretBox } from "../secrets";
import {
  DELIVERIES_PER_HOOK,
  hashId,
  organizationJson,
  repositoryJson,
  senderJson,
} from "./payload";
import type { WebhookEventInput } from "./types";

/**
 * What every delivery step needs, and nothing else: the store it records into, the public
 * URL its payloads name, the clock and fetch it runs on, and the box its secrets open with.
 * Passing it explicitly is what lets one dispatcher be several functions instead of one
 * closure with a hundred lines of body.
 */
export interface DeliveryContext {
  store: Store;
  publicUrl: string;
  now: () => number;
  fetch: typeof fetch;
  allowPrivate: boolean;
  secrets: WebhookSecretBox;
}

/**
 * Where a hook's deliveries and status live. A repository hook is scoped to its
 * repository; a group hook has no single repository, so it lives globally and every
 * delivery carries the group it belongs to.
 */
export function scopeFor(ctx: DeliveryContext, repo: string, group?: string) {
  if (!group) {
    const scoped = ctx.store.repo(repo);
    return {
      hooks: scoped.webhooks,
      deliveries: scoped.webhookDeliveries,
      targetType: "repository",
      targetId: hashId(repo),
      wrap: (record: WebhookDeliveryRecord) => record as WebhookDeliveryRecord & { group?: string },
    };
  }
  return {
    hooks: ctx.store.groupWebhooks,
    deliveries: ctx.store.groupWebhookDeliveries,
    targetType: "organization",
    targetId: hashId(`group:${group}`),
    wrap: (record: WebhookDeliveryRecord) =>
      ({ ...record, group }) as WebhookDeliveryRecord & { group?: string },
  };
}

export async function recordDelivery(
  ctx: DeliveryContext,
  repo: string,
  record: WebhookDeliveryRecord,
  group?: string,
): Promise<void> {
  const scope = scopeFor(ctx, repo, group);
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

export async function rememberStatus(
  ctx: DeliveryContext,
  repo: string,
  webhookId: string,
  status: number,
  at: number,
  group?: string,
): Promise<void> {
  const scope = scopeFor(ctx, repo, group);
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
export async function payloadFor(
  ctx: DeliveryContext,
  input: WebhookEventInput & { group?: string },
): Promise<string> {
  if (input.rawBody !== undefined) return input.rawBody;
  const repoMeta = await ctx.store.repositories.get(input.repo);
  if (!repoMeta) throw new Error(`unknown repository ${input.repo}`);

  const payload: Record<string, unknown> = {
    ...(input.action ? { action: input.action } : {}),
    ...(input.data ?? {}),
    repository: repositoryJson(ctx.publicUrl, repoMeta),
    // A group hook sees the same event, and the group is what it was installed for.
    ...(input.group ? { organization: organizationJson(ctx.publicUrl, input.group) } : {}),
  };
  const sender = senderJson(input.actor);
  if (sender) payload.sender = sender;
  return JSON.stringify(payload);
}
