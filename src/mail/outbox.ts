/**
 * The outbound mail queue (D37).
 *
 * Enqueuing is cheap and synchronous; sending is a drain that the single writer runs on a
 * timer. That separation is the whole design: a route never waits for a relay, and a relay
 * that is down delays notifications instead of failing the action that caused them.
 *
 * Retries are bounded and backed off. A 5xx from the relay is not retried at all — the
 * relay said never, and a queue that keeps asking is a queue that never drains.
 */

import type { LeaseQueue, OutboxRecord, Store } from "../store/types";
import { log } from "../lib/logger";
import { metrics } from "../lib/metrics";
import { leasesOf } from "../delivery/lease";
import { createMailQueue, enqueueMailLease } from "./queue";
import { sendMail, type SmtpConfig } from "./smtp";

const MAX_ATTEMPTS = 5;
const BASE_DELAY_SECONDS = 30;

export interface OutboxDeps {
  store: Store;
  config: SmtpConfig;
  now: () => number;
  /** The store's lease table; normally discovered from the store (0040). */
  leases?: LeaseQueue;
}

export async function enqueueMail(
  store: Store,
  input: {
    to: string;
    from: string;
    subject: string;
    text: string;
    about?: string;
    at: number;
  },
): Promise<OutboxRecord | undefined> {
  const record: OutboxRecord = {
    id: crypto.randomUUID(),
    version: 1,
    to: input.to,
    from: input.from,
    subject: input.subject,
    text: input.text,
    createdAt: input.at,
    attempts: 0,
    nextAttemptAt: input.at,
    status: "queued",
    ...(input.about ? { about: input.about } : {}),
  };

  try {
    await store.outbox.put(record, 0);
    metrics.increment("korrekt_mail_queued_total");

    // The record is the delivery log; the lease is what any replica can claim. A lease
    // write that fails leaves a queued record, which the drain adopts rather than loses.
    const leases = leasesOf(store);
    if (leases) {
      try {
        await enqueueMailLease(leases, record, input.at);
      } catch (error) {
        log.warn("could not lease a queued mail record", { outbox: record.id, error });
      }
    }
    return record;
  } catch (error) {
    // Mail is advisory, exactly like an in-app notification: the action that caused it
    // already happened and must not be undone by a queue write.
    log.warn("could not queue mail", { error });
    return undefined;
  }
}

export function nextAttemptAt(attempts: number, now: number): number {
  const delay = Math.min(BASE_DELAY_SECONDS * 2 ** Math.max(attempts - 1, 0), 3600);
  return now + delay;
}

export async function drainOutbox(
  deps: OutboxDeps,
  limit = 10,
): Promise<{ sent: number; retried: number; failed: number }> {
  const leases = deps.leases ?? leasesOf(deps.store);
  if (leases) {
    // The lease path (0040). The JSONL fallback below remains for the store tests use and
    // for a deployment whose data volume has not moved to SQL yet.
    const result = await createMailQueue({
      store: deps.store,
      leases,
      send: (mail) => sendMail(deps.config, mail),
      now: deps.now,
    }).drain(limit);
    return { sent: result.sent, retried: result.retried, failed: result.failed };
  }

  const now = deps.now();
  const due = (await deps.store.outbox.list())
    .filter((record) => record.status === "queued" && record.nextAttemptAt <= now)
    .sort((left, right) => left.nextAttemptAt - right.nextAttemptAt)
    .slice(0, limit);

  let sent = 0;
  let retried = 0;
  let failed = 0;

  for (const record of due) {
    const result = await sendMail(deps.config, {
      to: record.to,
      from: record.from,
      subject: record.subject,
      text: record.text,
    });
    const attempts = record.attempts + 1;
    const at = deps.now();

    if (result.ok) {
      await deps.store.outbox.put(
        { ...record, attempts, status: "sent", sentAt: at, version: record.version + 1 },
        record.version,
      );
      metrics.increment("korrekt_mail_sent_total");
      sent++;
      continue;
    }

    const giveUp = !result.retryable || attempts >= MAX_ATTEMPTS;
    await deps.store.outbox.put(
      {
        ...record,
        attempts,
        status: giveUp ? "failed" : "queued",
        lastError: result.error.slice(0, 300),
        ...(giveUp ? {} : { nextAttemptAt: nextAttemptAt(attempts, at) }),
        version: record.version + 1,
      },
      record.version,
    );

    if (giveUp) {
      metrics.increment("korrekt_mail_failed_total");
      log.warn("mail delivery gave up", { to: record.to, attempts, error: result.error });
      failed++;
    } else {
      retried++;
    }
  }

  return { sent, retried, failed };
}
