import type { WebhookDeliveryRecord } from "../../store/types";
import {
  DELIVERIES_PER_HOOK,
  MAX_REQUEST_CHARS,
  MAX_RESPONSE_BYTES,
  USER_AGENT,
  webhookSignature,
} from "./payload";
import {
  payloadFor,
  recordDelivery,
  rememberStatus,
  scopeFor,
  type DeliveryContext,
} from "./context";
import type { WebhookDeliveryInput } from "./types";
import { privateTargetReason } from "./urls";

/**
 * One delivery attempt: build the body once, sign it if the hook has a secret, POST it, and
 * record what happened. Every path returns a record — a refusal to send is an outcome the
 * delivery log must hold, not an exception for the caller to swallow.
 */
export async function perform(
  ctx: DeliveryContext,
  input: WebhookDeliveryInput,
): Promise<WebhookDeliveryRecord> {
  const { repo, webhook, group, event, action, actor, data, rawBody, redeliveryOf, attempt } =
    input;
  const scope = scopeFor(ctx, repo, group);
  // The GUID is stable across retries, so a receiver can deduplicate; the record id is
  // per attempt, because the delivery log is a list of attempts and versions do not
  // rewrite history here.
  const deliveryId = input.deliveryId ?? crypto.randomUUID();
  const recordId = attempt === undefined ? deliveryId : `${deliveryId}-${attempt}`;
  const audit = {
    ...(attempt !== undefined ? { deliveryId, attempt } : {}),
  };
  const at = ctx.now();
  const body = await payloadFor(ctx, {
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
    secret = await ctx.secrets.open(webhook.secretCiphertext);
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
      await recordDelivery(ctx, repo, failed, group);
      await rememberStatus(ctx, repo, webhook.id, 0, at, group);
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
    await recordDelivery(ctx, repo, failed, group);
    return failed;
  }

  const refusal = await privateTargetReason(url, ctx.allowPrivate);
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
    await recordDelivery(ctx, repo, failed, group);
    await rememberStatus(ctx, repo, webhook.id, 0, at, group);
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
    const response = await ctx.fetch(url, {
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

  const completedAt = ctx.now();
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
  await recordDelivery(ctx, repo, record, group);
  await rememberStatus(ctx, repo, webhook.id, status, completedAt, group);
  return record;
}
