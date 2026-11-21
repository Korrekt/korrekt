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

import type { OutboxRecord, Store } from "../store/types";
import { log } from "../lib/logger";
import { metrics } from "../lib/metrics";
import { sendMail, type SmtpConfig } from "./smtp";

const MAX_ATTEMPTS = 5;
const BASE_DELAY_SECONDS = 30;

export interface OutboxDeps {
  store: Store;
  config: SmtpConfig;
  now: () => number;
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
