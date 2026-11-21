import { afterEach, describe, expect, test } from "bun:test";

import { createMailQueue } from "../src/mail/queue";
import { enqueueMail, drainOutbox } from "../src/mail/outbox";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import { sqliteDriver } from "../src/store/sql";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import type { OutboxRecord } from "../src/store/types";
import type { SendResult, SmtpConfig } from "../src/mail/smtp";

const NOW = 1_700_000_000;

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function harness(): Promise<{ sql: SqlStore; clock: { now: number } }> {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "mail-outbox-test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const clock = { now: NOW };
  const sql = await createSqlStore({ driver, now: () => clock.now });
  closers.push(() => sql.close());
  return { sql, clock };
}

async function queued(sql: SqlStore, clock: { now: number }): Promise<OutboxRecord> {
  const record = await enqueueMail(sql, {
    to: "octocat@example.test",
    from: "korrekt@example.test",
    subject: "[acme/widgets] an issue",
    text: "body",
    about: "acme/widgets#1",
    at: clock.now,
  });
  expect(record).toBeDefined();
  return record!;
}

function retryable(): SendResult {
  return { ok: false, retryable: true, error: "451 relay says not now" };
}

function permanent(): SendResult {
  return { ok: false, retryable: false, error: "550 no such user" };
}

describe("the mail outbox lease (0040)", () => {
  test("enqueuing writes both the delivery log and a lease", async () => {
    const { sql, clock } = await harness();
    const record = await queued(sql, clock);

    expect(record.status).toBe("queued");
    const [lease] = await sql.leases.list({ kind: "mail" });
    expect(lease?.state).toBe("queued");
    expect(JSON.parse(lease!.payload).outboxId).toBe(record.id);
  });

  test("a temporary refusal is retried with backoff, then sent", async () => {
    const { sql, clock } = await harness();
    const record = await queued(sql, clock);
    const results: SendResult[] = [retryable(), { ok: true }];

    const queue = createMailQueue({
      store: sql,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      maxAttempts: 4,
      baseDelaySeconds: 30,
      send: async () => results.shift()!,
    });

    expect(await queue.drain(5)).toEqual({ sent: 0, retried: 1, failed: 0, dropped: 0 });
    let stored = (await sql.outbox.get(record.id))!;
    expect(stored.status).toBe("queued");
    expect(stored.attempts).toBe(1);
    expect(stored.nextAttemptAt).toBe(NOW + 30);
    expect(stored.lastError).toContain("451");

    const [waiting] = await sql.leases.list({ kind: "mail" });
    expect(waiting?.leaseExpiresAt).toBe(NOW + 30);

    // Before the backoff elapses there is nothing to claim.
    clock.now += 29;
    expect(await queue.drain(5)).toEqual({ sent: 0, retried: 0, failed: 0, dropped: 0 });

    clock.now += 1;
    expect(await queue.drain(5)).toEqual({ sent: 1, retried: 0, failed: 0, dropped: 0 });
    stored = (await sql.outbox.get(record.id))!;
    expect(stored.status).toBe("sent");
    expect(stored.sentAt).toBe(NOW + 30);
    expect(stored.attempts).toBe(2);

    const [settled] = await sql.leases.list({ kind: "mail" });
    expect(settled?.state).toBe("sent");
    expect(settled?.leaseOwner).toBeNull();
  });

  test("a permanent 5xx is never retried", async () => {
    const { sql, clock } = await harness();
    const record = await queued(sql, clock);
    let sends = 0;

    const queue = createMailQueue({
      store: sql,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      maxAttempts: 6,
      send: async () => {
        sends += 1;
        return permanent();
      },
    });

    expect(await queue.drain(5)).toEqual({ sent: 0, retried: 0, failed: 1, dropped: 0 });
    clock.now += 7200;
    await queue.drain(5);

    expect(sends).toBe(1);
    const stored = (await sql.outbox.get(record.id))!;
    expect(stored.status).toBe("failed");
    expect(stored.attempts).toBe(1);
    expect(stored.lastError).toContain("550");
    const [lease] = await sql.leases.list({ kind: "mail" });
    expect(lease?.state).toBe("failed");
  });

  test("gives up after the attempt cap", async () => {
    const { sql, clock } = await harness();
    const record = await queued(sql, clock);
    let sends = 0;

    const queue = createMailQueue({
      store: sql,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      maxAttempts: 3,
      baseDelaySeconds: 10,
      send: async () => {
        sends += 1;
        return retryable();
      },
    });

    for (let pass = 0; pass < 5; pass += 1) {
      await queue.drain(5);
      clock.now += 3600;
    }

    expect(sends).toBe(3);
    const stored = (await sql.outbox.get(record.id))!;
    expect(stored.status).toBe("failed");
    expect(stored.attempts).toBe(3);
    const [lease] = await sql.leases.list({ kind: "mail" });
    expect(lease?.state).toBe("failed");
  });

  test("two replicas cannot both claim one message", async () => {
    const { sql, clock } = await harness();
    await queued(sql, clock);
    const senders: string[] = [];

    const build = (owner: string) =>
      createMailQueue({
        store: sql,
        leases: sql.leases,
        now: () => clock.now,
        owner,
        maxAttempts: 3,
        send: async () => {
          senders.push(owner);
          return { ok: true };
        },
      });

    const [a, b] = await Promise.all([build("replica-a").drain(1), build("replica-b").drain(1)]);
    expect(senders).toHaveLength(1);
    expect(a.sent + b.sent).toBe(1);
  });

  test("drainOutbox takes the lease path when the store has leases", async () => {
    const { sql, clock } = await harness();
    const record = await queued(sql, clock);

    const config: SmtpConfig = {
      host: "127.0.0.1",
      port: 1,
      secure: false,
      starttls: false,
      from: "korrekt@example.test",
    };

    // The injected SMTP client is not reachable; what this asserts is that the store's
    // leases are used at all — the connection failure is a retryable outcome, not a
    // message left untouched in the log.
    const outcome = await drainOutbox({ store: sql, config, now: () => clock.now }, 5);
    expect(outcome.sent).toBe(0);
    expect(outcome.retried).toBe(1);
    const stored = (await sql.outbox.get(record.id))!;
    expect(stored.attempts).toBe(1);
    expect(stored.status).toBe("queued");
  });

  test("an orphaned queued record is adopted by the next drain", async () => {
    const { sql, clock } = await harness();
    // A record written before the lease existed (or between the two writes).
    const record: OutboxRecord = {
      id: "orphan-1",
      version: 1,
      to: "octocat@example.test",
      from: "korrekt@example.test",
      subject: "orphan",
      text: "body",
      createdAt: NOW,
      attempts: 0,
      nextAttemptAt: NOW,
      status: "queued",
    };
    await sql.outbox.put(record, 0);

    let sends = 0;
    const queue = createMailQueue({
      store: sql,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      send: async () => {
        sends += 1;
        return { ok: true };
      },
    });

    expect(await queue.drain(5)).toEqual({ sent: 1, retried: 0, failed: 0, dropped: 0 });
    expect(sends).toBe(1);
    expect((await sql.outbox.get("orphan-1"))?.status).toBe("sent");
  });
});
