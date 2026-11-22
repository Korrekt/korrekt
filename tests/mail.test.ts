import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addressOf,
  buildMessage,
  dotStuff,
  parseSmtpUrl,
  sendMail,
  type SmtpConfig,
} from "../src/mail/smtp";
import { drainOutbox, enqueueMail, nextAttemptAt } from "../src/mail/outbox";
import { composeEmail, queueNotificationEmail, wantsEmail } from "../src/mail/notify";
import { createJsonlStore } from "../src/store/store";
import type { UserRecord } from "../src/store/types";

const dirs: string[] = [];
const servers: Array<{ stop(closeActive?: boolean): void }> = [];

function store() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-mail-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A sink in-process: enough SMTP to accept one message and write it down. */
function sink(options: { rejectWith?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-sink-"));
  dirs.push(dir);
  const messages: string[] = [];

  const listener = Bun.listen<{
    buffer: string;
    inData: boolean;
    body: string;
    from: string;
    to: string[];
  }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { buffer: "", inData: false, body: "", from: "", to: [] };
        socket.write("220 sink\r\n");
      },
      data(socket, chunk) {
        socket.data.buffer += new TextDecoder().decode(chunk);
        for (;;) {
          const end = socket.data.buffer.indexOf("\r\n");
          if (end === -1) return;
          const line = socket.data.buffer.slice(0, end);
          socket.data.buffer = socket.data.buffer.slice(end + 2);

          if (socket.data.inData) {
            if (line === ".") {
              socket.data.inData = false;
              messages.push(socket.data.body);
              socket.data.body = "";
              if (options.rejectWith) {
                socket.write(`${options.rejectWith} 5.0.0 refused\r\n`);
              } else {
                socket.write("250 2.0.0 ok\r\n");
              }
              continue;
            }
            socket.data.body += `${line}\r\n`;
            continue;
          }

          const upper = line.toUpperCase();
          if (upper.startsWith("EHLO")) socket.write("250-sink\r\n250 SIZE 10485760\r\n");
          else if (upper.startsWith("MAIL FROM:")) socket.write("250 ok\r\n");
          else if (upper.startsWith("RCPT TO:")) socket.write("250 ok\r\n");
          else if (upper === "DATA") {
            socket.data.inData = true;
            socket.write("354 go\r\n");
          } else if (upper === "QUIT") {
            socket.write("221 bye\r\n");
            socket.end();
          } else socket.write("250 ok\r\n");
        }
      },
    },
  });
  servers.push(listener);

  return { port: listener.port, messages, dir };
}

function configFor(port: number): SmtpConfig {
  return { host: "127.0.0.1", port, secure: false, starttls: false, from: "korrekt@localhost" };
}

describe("parseSmtpUrl", () => {
  test("reads a URL, a bare host and refuses nonsense", () => {
    expect(parseSmtpUrl("smtp://relay.example:587")).toMatchObject({
      host: "relay.example",
      port: 587,
      secure: false,
    });
    expect(parseSmtpUrl("smtps://relay.example")).toMatchObject({ port: 465, secure: true });
    expect(parseSmtpUrl("relay.example:2525")).toMatchObject({ host: "relay.example", port: 2525 });
    expect(parseSmtpUrl("smtp://user:secret@relay:25")).toMatchObject({
      user: "user",
      password: "secret",
    });
    expect(parseSmtpUrl("")).toBeUndefined();
    expect(parseSmtpUrl(undefined)).toBeUndefined();
  });
});

describe("message building", () => {
  test("writes CRLF headers and keeps threading headers", () => {
    const message = buildMessage(
      {
        to: "octocat@example.com",
        subject: "Grüße",
        text: "line one\nline two",
        inReplyTo: "<a@b>",
        references: ["<a@b>"],
      },
      "korrekt@localhost",
      0,
    );

    expect(message).toContain("\r\n");
    expect(message).toContain("To: octocat@example.com");
    // A non-ASCII subject is encoded; an ASCII one is left alone.
    expect(message).toContain("Subject: =?UTF-8?B?");
    expect(message).toContain("In-Reply-To: <a@b>");
    expect(message).toContain("References: <a@b>");
    expect(message.endsWith("\r\n")).toBe(true);
  });

  test("dot-stuffs so a body line cannot end DATA early", () => {
    expect(dotStuff("a\r\n. b")).toBe("a\r\n.. b");
    expect(dotStuff(".leading")).toBe("..leading");
  });

  test("an envelope address drops the display name", () => {
    expect(addressOf("Octo Cat <octo@example.com>")).toBe("octo@example.com");
    expect(addressOf("octo@example.com")).toBe("octo@example.com");
  });
});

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
