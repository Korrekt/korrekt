/**
 * The SMTP client (D37).
 *
 * Korrekt sends mail through whatever relay the operator already runs. There is no
 * dependency: `node:net` and `node:tls` ship with Bun, and the subset of RFC 5321 a relay
 * needs is small — EHLO, optional STARTTLS, optional AUTH, MAIL, RCPT, DATA, QUIT.
 *
 * Two rules matter more than the protocol:
 *
 * - A 4xx is the relay saying "not now", so the queue retries. A 5xx is the relay saying
 *   "never", so the queue stops; retrying a 5xx forever fills the log with the same
 *   refusal and never delivers anything.
 * - The body is written with dot-stuffing and CRLF. A message that loses a leading dot, or
 *   arrives with bare newlines, is one some relays mangle silently.
 */

import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";

export interface SmtpConfig {
  host: string;
  port: number;
  /** Implicit TLS on connect (`smtps://`), as opposed to STARTTLS. */
  secure: boolean;
  /** Try STARTTLS when the relay offers it. */
  starttls: boolean;
  user?: string;
  password?: string;
  /** Envelope sender. */
  from: string;
}

export interface OutgoingMail {
  to: string;
  from?: string;
  subject: string;
  text: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
}

export type SendResult =
  | { ok: true }
  | { ok: false; retryable: boolean; error: string };

/** `smtp://user:pass@relay:25`, `smtps://relay:465`, or a bare `relay:2525`. */
export function parseSmtpUrl(value: string | undefined): SmtpConfig | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;

  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `smtp://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }

  const secure = url.protocol === "smtps:";
  const port = Number(url.port || (secure ? 465 : 25));
  if (!url.hostname || !Number.isFinite(port) || port <= 0) return undefined;

  const from = url.searchParams.get("from") ?? url.username;

  return {
    host: url.hostname,
    port,
    secure,
    // A relay that does not offer STARTTLS answers 502, which is tolerated below.
    starttls: url.searchParams.get("starttls") !== "0" && !secure,
    ...(url.username ? { user: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    from: from ? decodeURIComponent(from) : "korrekt@localhost",
  };
}

/** RFC 5322, with the headers a mail client needs to thread a conversation. */
export function buildMessage(mail: OutgoingMail, from: string, now = Date.now()): string {
  const domain = from.split("@")[1] ?? "korrekt.localhost";
  const messageId = mail.messageId ?? `<${crypto.randomUUID()}@${domain}>`;
  const headers = [
    `From: ${from}`,
    `To: ${mail.to}`,
    `Subject: ${encodeHeader(mail.subject)}`,
    `Date: ${new Date(now).toUTCString()}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
  ];
  if (mail.inReplyTo) headers.push(`In-Reply-To: ${mail.inReplyTo}`);
  if (mail.references?.length) headers.push(`References: ${mail.references.join(" ")}`);
  headers.push("Content-Type: text/plain; charset=utf-8");
  headers.push("Content-Transfer-Encoding: 8bit");

  return `${headers.join("\r\n")}\r\n\r\n${mail.text.replace(/\r?\n/g, "\r\n")}\r\n`;
}

/** Only non-ASCII needs encoding; encoding plain ASCII makes a log unreadable. */
function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** A dot at the start of a line would end DATA early. */
export function dotStuff(body: string): string {
  return body.replace(/(^|\r\n)\./g, "$1..");
}

interface Reply {
  code: number;
  text: string;
}

class SmtpRefusal extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

function refused(reply: Reply, stage: string): SmtpRefusal {
  // 4xx is temporary (greylisting, mailbox busy); 5xx is permanent.
  return new SmtpRefusal(`smtp ${stage} ${reply.code}: ${reply.text}`, reply.code < 500);
}

/**
 * One conversation on one connection. SMTP is line-oriented, and a multiline reply is a
 * run of `250-` lines ended by a `250 ` line, so the reader keeps that state.
 */
class Session {
  #socket: Socket;
  #host: string;
  #buffer = "";
  #pending:
    | { resolve: (reply: Reply) => void; reject: (error: Error) => void }
    | undefined;

  constructor(socket: Socket, host: string) {
    this.#socket = socket;
    this.#host = host;
    this.#attach(socket);
  }

  #attach(socket: Socket): void {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.#feed(chunk));
    socket.on("error", (error: Error) => {
      const pending = this.#pending;
      this.#pending = undefined;
      pending?.reject(error);
    });
  }

  #feed(chunk: string): void {
    this.#buffer += chunk;
    for (;;) {
      const end = this.#buffer.indexOf("\r\n");
      if (end === -1) return;
      const line = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + 2);
      // A hyphen after the code means more lines belong to this reply.
      if (line.length > 3 && line[3] === "-") continue;
      const pending = this.#pending;
      this.#pending = undefined;
      pending?.resolve({ code: Number(line.slice(0, 3)), text: line.slice(4) });
      return;
    }
  }

  readReply(): Promise<Reply> {
    return new Promise<Reply>((resolve, reject) => {
      this.#pending = { resolve, reject };
      // A relay that goes quiet must not hang a queue drain.
      setTimeout(() => {
        if (this.#pending?.resolve !== resolve) return;
        this.#pending = undefined;
        reject(new Error("smtp timeout"));
      }, 15_000);
    });
  }

  async command(line: string): Promise<Reply> {
    const reply = this.readReply();
    this.#socket.write(`${line}\r\n`);
    return reply;
  }

  /** Upgrade in place. `Bun.connect` cannot do this, which is why the node socket is used. */
  async startTls(): Promise<void> {
    const upgraded = tlsConnect({ socket: this.#socket, servername: this.#host });
    await new Promise<void>((resolve, reject) => {
      upgraded.once("error", reject);
      upgraded.once("secureConnect", () => resolve());
    });
    this.#socket = upgraded;
    this.#attach(upgraded);
  }

  /**
   * DATA ends with a line containing only a dot. `buildMessage` ends with CRLF, so the
   * terminator appends to it rather than replacing anything.
   */
  async data(message: string): Promise<Reply> {
    const reply = this.readReply();
    this.#socket.write(`${dotStuff(message)}.\r\n`);
    return reply;
  }

  close(): void {
    this.#socket.destroy();
  }
}

export async function sendMail(config: SmtpConfig, mail: OutgoingMail): Promise<SendResult> {
  const from = mail.from ?? config.from;
  const message = buildMessage(mail, from);

  const socket = config.secure
    ? tlsConnect({ host: config.host, port: config.port, servername: config.host })
    : netConnect({ host: config.host, port: config.port });

  const session = new Session(socket, config.host);

  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.once(config.secure ? "secureConnect" : "connect", () => resolve());
    });

    const greeting = await session.readReply();
    if (greeting.code !== 220) throw new Error(`smtp greeting ${greeting.code}`);

    const ehlo = await session.command("EHLO korrekt");
    if (ehlo.code !== 250) throw new Error(`smtp EHLO ${ehlo.code}`);

    if (config.starttls) {
      const starttls = await session.command("STARTTLS");
      // 502 is "I do not offer that": a plaintext relay, not a failure.
      if (starttls.code === 220) {
        await session.startTls();
        const again = await session.command("EHLO korrekt");
        if (again.code !== 250) throw new Error(`smtp EHLO after STARTTLS ${again.code}`);
      } else if (starttls.code !== 502) {
        throw refused(starttls, "STARTTLS");
      }
    }

    if (config.user && config.password) {
      const plain = Buffer.from(`\u0000${config.user}\u0000${config.password}`).toString("base64");
      const auth = await session.command(`AUTH PLAIN ${plain}`);
      if (auth.code !== 235) throw refused(auth, "AUTH");
    }

    const mailFrom = await session.command(`MAIL FROM:<${addressOf(from)}>`);
    if (mailFrom.code !== 250) throw refused(mailFrom, "MAIL FROM");

    const rcpt = await session.command(`RCPT TO:<${addressOf(mail.to)}>`);
    if (rcpt.code !== 250 && rcpt.code !== 251) throw refused(rcpt, "RCPT TO");

    const data = await session.command("DATA");
    if (data.code !== 354) throw refused(data, "DATA");

    const sent = await session.data(message);
    if (sent.code !== 250) throw refused(sent, "message");

    await session.command("QUIT").catch(() => undefined);
    return { ok: true };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    const retryable = error instanceof SmtpRefusal ? error.retryable : isTransient(text);
    return { ok: false, retryable, error: text };
  } finally {
    session.close();
  }
}

function isTransient(message: string): boolean {
  if (/timeout|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|EPIPE/i.test(message)) {
    return true;
  }
  const code = /smtp [A-Z ]+(\d{3})/.exec(message)?.[1];
  return code ? code.startsWith("4") : false;
}

/** `Name <a@b>` → `a@b`; the envelope takes addresses, not display names. */
export function addressOf(value: string): string {
  const match = /<([^>]+)>/.exec(value);
  return (match?.[1] ?? value).trim();
}
