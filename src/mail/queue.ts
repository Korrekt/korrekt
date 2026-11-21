/**
 * The email outbox as a leased queue (0040).
 *
 * The record in `store.outbox` is the delivery log an operator reads; the `leases` row is
 * what makes exactly one replica send it. Enqueuing writes both, in that order, so a crash
 * between them leaves a queued record that the reconciliation pass can adopt rather than a
 * message nobody knows about.
 *
 * A 5xx is the relay saying "never". It is not retried — unlike a webhook, where a 5xx is
 * usually a service that will come back — because a mail queue that keeps asking a relay
 * that has refused a recipient fills the log and never drains.
 */

import { log } from "../lib/logger";
import { metrics } from "../lib/metrics";
import type {
  LeaseEntry,
  LeaseQueue,
  OutboxRecord,
  Store,
} from "../store/types";
import {
  DEFAULT_BASE_DELAY_SECONDS,
  DEFAULT_MAX_DELAY_SECONDS,
  backoffSeconds,
  leaseOwner,
} from "../delivery/lease";
import type { OutgoingMail, SendResult } from "./smtp";

export const MAIL_LEASE_KIND = "mail";

/** Same cap as the JSONL drain kept: five attempts, about half an hour at the default base. */
const DEFAULT_MAIL_ATTEMPTS = 5;

/**
 * Longer than a webhook's lease: an SMTP conversation is a greeting, EHLO, TLS, AUTH,
 * three commands and a body, and a slow relay is still a working relay. If it truly hangs,
 * the lease expires and the message is claimed again — a duplicate send is worse than no
 * mail, but both are better than a queue that never drains.
 */
const MAIL_LEASE_SECONDS = 120;

export interface MailJob {
  outboxId: string;
  to: string;
  from: string;
  subject: string;
  text: string;
}

export interface MailQueueDeps {
  store: Store;
  leases: LeaseQueue;
  /** Injected so tests need no SMTP server; production passes `sendMail(config, …)`. */
  send: (mail: OutgoingMail) => Promise<SendResult>;
  now: () => number;
  owner?: string;
  maxAttempts?: number;
  baseDelaySeconds?: number;
  maxDelaySeconds?: number;
  leaseSeconds?: number;
}

export interface MailDrainResult {
  sent: number;
  retried: number;
  failed: number;
  dropped: number;
}

export interface MailQueue {
  enqueue(record: OutboxRecord): Promise<LeaseEntry>;
  drain(limit?: number): Promise<MailDrainResult>;
  reap(): Promise<number>;
}

function jobOf(record: OutboxRecord): MailJob {
  return {
    outboxId: record.id,
    to: record.to,
    from: record.from,
    subject: record.subject,
    text: record.text,
  };
}

/** One enqueue, without constructing a drainer. */
export function enqueueMailLease(
  leases: LeaseQueue,
  record: OutboxRecord,
  now: number,
): Promise<LeaseEntry> {
  return leases.enqueue({
    kind: MAIL_LEASE_KIND,
    scope: "",
    payload: JSON.stringify(jobOf(record)),
    state: "queued",
    now,
  });
}

export function createMailQueue(deps: MailQueueDeps): MailQueue {
  const owner = deps.owner ?? leaseOwner("mail");
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAIL_ATTEMPTS;
  const baseDelay = deps.baseDelaySeconds ?? DEFAULT_BASE_DELAY_SECONDS;
  const maxDelay = deps.maxDelaySeconds ?? DEFAULT_MAX_DELAY_SECONDS;
  const leaseSeconds = deps.leaseSeconds ?? MAIL_LEASE_SECONDS;

  async function enqueue(record: OutboxRecord): Promise<LeaseEntry> {
    return enqueueMailLease(deps.leases, record, deps.now());
  }

  async function settle(
    record: OutboxRecord,
    changes: Partial<OutboxRecord>,
  ): Promise<void> {
    const next: OutboxRecord = {
      ...record,
      ...changes,
      version: record.version + 1,
    };
    try {
      await deps.store.outbox.put(next, record.version);
    } catch (error) {
      // A concurrent write means this attempt's facts lost the compare-and-set. The mail
      // itself was sent or refused, so the lease still settles; the log may be a version
      // behind, which is visible rather than silently overwritten.
      log.warn("could not update the mail delivery log", { outbox: record.id, error });
    }
  }

  async function finish(row: LeaseEntry, state: string): Promise<void> {
    const released = await deps.leases.release(row.id, owner, { state, now: deps.now() });
    if (!released) {
      log.warn("mail lease expired before it could be settled", { lease: row.id, state });
    }
  }

  async function attempt(row: LeaseEntry): Promise<"sent" | "retried" | "failed" | "dropped"> {
    let job: MailJob;
    try {
      job = JSON.parse(row.payload) as MailJob;
    } catch {
      log.error("mail queue row is not readable", { lease: row.id });
      await finish(row, "failed");
      return "failed";
    }

    const record = await deps.store.outbox.get(job.outboxId);
    if (!record) {
      await finish(row, "dropped");
      return "dropped";
    }
    if (record.status === "sent" || record.status === "failed") {
      // The attempt that wrote this outcome may have died before releasing the lease.
      await finish(row, record.status);
      return "dropped";
    }
    if (row.attempts > maxAttempts) {
      await settle(record, {
        status: "failed",
        attempts: row.attempts,
        lastError: "retry cap reached while the previous attempt held the lease",
      });
      await finish(row, "failed");
      return "failed";
    }

    const result = await deps.send({
      to: record.to,
      from: record.from,
      subject: record.subject,
      text: record.text,
    });
    const at = deps.now();

    if (result.ok) {
      await settle(record, {
        status: "sent",
        attempts: row.attempts,
        sentAt: at,
      });
      await finish(row, "sent");
      metrics.increment("korrekt_mail_sent_total");
      return "sent";
    }

    // A permanent 5xx (or any refusal the SMTP client reports as non-retryable) is never
    // retried, even on the first attempt.
    const exhausted = row.attempts >= maxAttempts;
    if (!result.retryable || exhausted) {
      await settle(record, {
        status: "failed",
        attempts: row.attempts,
        lastError: result.error.slice(0, 300),
      });
      await finish(row, "failed");
      metrics.increment("korrekt_mail_failed_total");
      log.warn("mail delivery gave up", {
        to: record.to,
        attempts: row.attempts,
        error: result.error,
      });
      return "failed";
    }

    const delay = backoffSeconds(row.attempts, baseDelay, maxDelay);
    await settle(record, {
      status: "queued",
      attempts: row.attempts,
      lastError: result.error.slice(0, 300),
      nextAttemptAt: at + delay,
    });
    // Not released: the future expiry is the backoff, exactly as for webhooks.
    await deps.leases.renew(row.id, owner, { now: at, ttlSeconds: delay });
    metrics.increment("korrekt_mail_retried_total");
    return "retried";
  }

  /**
   * Queued records with no lease row: a crash between the two writes, or a deployment that
   * moved from the JSONL drain to the lease queue. Adopting them costs one list per pass
   * and is what makes the migration invisible.
   */
  async function adoptOrphans(): Promise<void> {
    const queued = (await deps.store.outbox.list()).filter(
      (record) => record.status === "queued",
    );
    if (queued.length === 0) return;

    const live = new Set(
      (await deps.leases.list({ kind: MAIL_LEASE_KIND }))
        .filter((row) => row.state === "queued")
        .map((row) => {
          try {
            return (JSON.parse(row.payload) as MailJob).outboxId;
          } catch {
            return "";
          }
        }),
    );

    for (const record of queued) {
      if (live.has(record.id)) continue;
      if (record.attempts >= maxAttempts) {
        // Its lease reached the cap but the log write lost a race. Adopting it would reset
        // the count and retry a message that has already had every chance it gets.
        await settle(record, {
          status: "failed",
          lastError: record.lastError ?? "retry cap reached",
        });
        continue;
      }
      // Reading the log then queueing is safe to race: the worst case is two rows for one
      // message, and the first to send settles it while the second sees `sent` and drops.
      try {
        await enqueue(record);
      } catch (error) {
        log.warn("could not adopt an orphaned mail record", { outbox: record.id, error });
      }
    }
  }

  async function drain(limit = 10): Promise<MailDrainResult> {
    const result: MailDrainResult = { sent: 0, retried: 0, failed: 0, dropped: 0 };

    try {
      await deps.leases.reap({ kind: MAIL_LEASE_KIND, now: deps.now() });
      await adoptOrphans();
    } catch (error) {
      log.warn("mail queue upkeep failed", { error });
    }

    for (let processed = 0; processed < limit; processed += 1) {
      const row = await deps.leases.claim({
        kind: MAIL_LEASE_KIND,
        owner,
        now: deps.now(),
        ttlSeconds: leaseSeconds,
      });
      if (!row) break;

      const outcome = await attempt(row);
      if (outcome === "sent") result.sent += 1;
      else if (outcome === "retried") result.retried += 1;
      else if (outcome === "failed") result.failed += 1;
      else result.dropped += 1;
    }

    return result;
  }

  async function reap(): Promise<number> {
    return deps.leases.reap({ kind: MAIL_LEASE_KIND, now: deps.now() });
  }

  return { enqueue, drain, reap };
}
