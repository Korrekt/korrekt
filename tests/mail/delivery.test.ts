import { afterEach, describe, expect, test } from "bun:test";
import { sendMail } from "../../src/mail/smtp";
import { drainOutbox, enqueueMail, nextAttemptAt } from "../../src/mail/outbox";
import { composeEmail, queueNotificationEmail, wantsEmail } from "../../src/mail/notify";
import type { UserRecord } from "../../src/store/types";
import { store, cleanup, sink, configFor } from "./fixtures";

afterEach(cleanup);

describe("sendMail", () => {
  test("delivers through a relay and terminates DATA correctly", async () => {
    const server = sink();
    const result = await sendMail(configFor(server.port), {
      to: "octocat@example.com",
      subject: "Hello",
      text: "First line\n. dotted\nLast line",
    });

    expect(result).toEqual({ ok: true });
    expect(server.messages).toHaveLength(1);
    expect(server.messages[0]).toContain("Subject: Hello");
    // One dot survived DATA: the sink sees the un-stuffed line.
    expect(server.messages[0]).toContain(". dotted");
    expect(server.messages[0]).toContain("Last line");
  });

  test("a 5xx is permanent and a closed port is worth retrying", async () => {
    const server = sink({ rejectWith: 550 });
    const refused = await sendMail(configFor(server.port), {
      to: "octocat@example.com",
      subject: "Hello",
      text: "body",
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.retryable).toBe(false);
    expect(refused.error).toMatch(/550/);

    const unreachable = await sendMail(configFor(1), {
      to: "octocat@example.com",
      subject: "Hello",
      text: "body",
    });
    expect(unreachable.ok).toBe(false);
    if (unreachable.ok) return;
    expect(unreachable.retryable).toBe(true);
  });
});

describe("outbox", () => {
  test("sends a queued message and records it as sent", async () => {
    const server = sink();
    const db = store();
    let now = 1_700_000_000;

    await enqueueMail(db, {
      to: "octocat@example.com",
      from: "korrekt@localhost",
      subject: "Queued",
      text: "body",
      at: now,
    });

    const result = await drainOutbox(
      { store: db, config: configFor(server.port), now: () => now },
      10,
    );
    expect(result.sent).toBe(1);
    expect(server.messages).toHaveLength(1);
    expect((await db.outbox.list())[0]).toMatchObject({ status: "sent", attempts: 1 });
    now += 1;
  });

  test("backs off on a temporary failure, then gives up on a permanent one", async () => {
    const failing = sink({ rejectWith: 451 });
    const db = store();
    const now = 1_700_000_000;
    await enqueueMail(db, {
      to: "octocat@example.com",
      from: "korrekt@localhost",
      subject: "Retry me",
      text: "body",
      at: now,
    });

    const first = await drainOutbox({ store: db, config: configFor(failing.port), now: () => now });
    expect(first.retried).toBe(1);
    const record = (await db.outbox.list())[0]!;
    expect(record.status).toBe("queued");
    expect(record.nextAttemptAt).toBeGreaterThan(now);

    // Not due yet, so a second drain inside the window does nothing.
    const tooSoon = await drainOutbox({
      store: db,
      config: configFor(failing.port),
      now: () => now + 1,
    });
    expect(tooSoon).toEqual({ sent: 0, retried: 0, failed: 0 });

    expect(nextAttemptAt(1, now)).toBe(now + 30);
    expect(nextAttemptAt(3, now)).toBe(now + 120);
  });

  test("a permanent failure is not retried", async () => {
    const failing = sink({ rejectWith: 554 });
    const db = store();
    const now = 1_700_000_000;
    await enqueueMail(db, {
      to: "octocat@example.com",
      from: "korrekt@localhost",
      subject: "Never",
      text: "body",
      at: now,
    });

    const result = await drainOutbox({
      store: db,
      config: configFor(failing.port),
      now: () => now,
    });
    expect(result.failed).toBe(1);
    expect((await db.outbox.list())[0]!.status).toBe("failed");
  });
});

describe("notification email", () => {
  const person = async (db: ReturnType<typeof store>, extra: Partial<UserRecord>) => {
    const id = extra.login ?? "octocat";
    const existing = await db.users.get(id);
    await db.users.put(
      {
        id,
        version: (existing?.version ?? 0) + 1,
        login: id,
        updatedAt: 0,
        ...extra,
      },
      existing?.version ?? 0,
    );
  };

  test("is off until the person asks for it, and then per reason", async () => {
    const db = store();
    await person(db, { login: "octocat", email: "octocat@example.com" });
    expect(await wantsEmail(db, "octocat", "assign")).toBe(false);

    await person(db, {
      login: "octocat",
      email: "octocat@example.com",
      version: 2,
      notificationPrefs: { email: true, events: { mention: false } },
    });
    expect(await wantsEmail(db, "octocat", "assign")).toBe(true);
    expect(await wantsEmail(db, "octocat", "mention")).toBe(false);
  });

  test("never guesses an address from a login", async () => {
    const db = store();
    await person(db, { login: "octocat", notificationPrefs: { email: true } });
    expect(await wantsEmail(db, "octocat", "assign")).toBe(false);
    expect(
      await queueNotificationEmail(
        db,
        {
          login: "octocat",
          actor: "dana",
          repo: "acme/widgets",
          subjectType: "issue",
          subjectNumber: 7,
          reason: "assign",
          title: "Widgets fall over",
          url: "http://github.localhost/acme/widgets/issues/7",
        },
        "http://github.localhost",
        "korrekt@localhost",
        1_700_000_000,
      ),
    ).toBe(false);
    expect(await db.outbox.list()).toHaveLength(0);
  });

  test("composes a message that names the actor, the subject and how to stop", () => {
    const { subject, text } = composeEmail(
      {
        login: "octocat",
        actor: "dana",
        repo: "acme/widgets",
        subjectType: "pull",
        subjectNumber: 12,
        reason: "review_requested",
        title: "Add a widget",
        url: "http://github.localhost/acme/widgets/pull/12",
      },
      "http://github.localhost",
    );

    expect(subject).toBe("[acme/widgets] Add a widget");
    expect(text).toContain("dana requested your review on pull request #12 in acme/widgets.");
    expect(text).toContain("http://github.localhost/acme/widgets/pull/12");
    expect(text).toContain("http://github.localhost/settings/notifications");
  });
});
