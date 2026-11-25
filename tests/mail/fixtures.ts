import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addressOf,
  buildMessage,
  dotStuff,
  parseSmtpUrl,
  sendMail,
  type SmtpConfig,
} from "../../src/mail/smtp";
import { drainOutbox, enqueueMail, nextAttemptAt } from "../../src/mail/outbox";
import { composeEmail, queueNotificationEmail, wantsEmail } from "../../src/mail/notify";
import { createJsonlStore } from "../../src/store/store";
import type { UserRecord } from "../../src/store/types";

export const dirs: string[] = [];
export const servers: Array<{ stop(closeActive?: boolean): void }> = [];

export function store() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-mail-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

export function cleanup(): void {
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A sink in-process: enough SMTP to accept one message and write it down. */
export function sink(options: { rejectWith?: number } = {}) {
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

export function configFor(port: number): SmtpConfig {
  return { host: "127.0.0.1", port, secure: false, starttls: false, from: "korrekt@localhost" };
}
