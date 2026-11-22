#!/usr/bin/env bun
/**
 * A development mail sink (D37).
 *
 * Nothing leaves the machine: this accepts SMTP on 2525, writes every message to `.mail/`
 * as `.eml` plus a `.json` envelope, and serves a list at http://localhost:8025. It is
 * how email notifications get tested without a relay, an inbox, or a third-party service.
 *
 * Port 25 is deliberately not used: it needs root, and on a workstation it is usually the
 * local MTA, which would swallow the message before we ever saw it.
 *
 *     bun run mail
 *     KORREKT_SMTP_URL=smtp://localhost:2525 bun run dev
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SMTP_PORT = Number(process.env.MAIL_SINK_SMTP_PORT ?? "2525");
const HTTP_PORT = Number(process.env.MAIL_SINK_HTTP_PORT ?? "8025");
const MAIL_DIR = process.env.MAIL_SINK_DIR ?? ".mail";
// Loopback by default, because a sink that accepts mail from the network is a relay.
// A container needs 0.0.0.0 to be reachable through a published port.
const BIND = process.env.MAIL_SINK_BIND ?? "127.0.0.1";

mkdirSync(MAIL_DIR, { recursive: true });

interface Envelope {
  id: string;
  receivedAt: string;
  peer: string;
  from: string;
  to: string[];
  subject: string;
  file: string;
  size: number;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function envelopeFor(id: string): Envelope | undefined {
  try {
    return JSON.parse(readFileSync(join(MAIL_DIR, `${id}.json`), "utf8")) as Envelope;
  } catch {
    return undefined;
  }
}

function listEnvelopes(): Envelope[] {
  return readdirSync(MAIL_DIR)
    .filter((name) => name.endsWith(".json"))
    .map((name) => envelopeFor(name.replace(/\.json$/, "")))
    .filter((item): item is Envelope => item !== undefined)
    .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
}

/** The subject is the one header a person looks for, and quoted-printable is not needed. */
function subjectOf(raw: string): string {
  const encoded = /^Subject: (.*)$/m.exec(raw)?.[1] ?? "(no subject)";
  const encodedWords = /^=\?UTF-8\?B\?(.+)\?=$/.exec(encoded.trim());
  if (encodedWords?.[1]) {
    try {
      return Buffer.from(encodedWords[1], "base64").toString("utf8");
    } catch {
      return encoded;
    }
  }
  return encoded;
}

const listener = Bun.listen<{
  buffer: string;
  inData: boolean;
  message: string;
  from: string;
  to: string[];
}>({
  hostname: BIND,
  port: SMTP_PORT,
  socket: {
    open(socket) {
      socket.data = { buffer: "", inData: false, message: "", from: "", to: [] };
      socket.write("220 korrekt-mail-sink ESMTP\r\n");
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
            const id = `${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto
              .randomUUID()
              .slice(0, 8)}`;
            const raw = socket.data.message.replace(/\r\n\.\./g, "\r\n.");
            const file = `${id}.eml`;
            writeFileSync(join(MAIL_DIR, file), raw);
            const envelope: Envelope = {
              id,
              receivedAt: new Date().toISOString(),
              peer: `${socket.remoteAddress}`,
              from: socket.data.from,
              to: socket.data.to,
              subject: subjectOf(raw),
              file,
              size: raw.length,
            };
            writeFileSync(join(MAIL_DIR, `${id}.json`), JSON.stringify(envelope, null, 2));
            console.log(`mail: ${envelope.subject} to ${envelope.to.join(", ")} (${file})`);
            socket.data.message = "";
            socket.data.from = "";
            socket.data.to = [];
            socket.write("250 2.0.0 queued\r\n");
            continue;
          }
          socket.data.message += `${line}\r\n`;
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith("EHLO") || upper.startsWith("HELO")) {
          socket.write("250-korrekt-mail-sink\r\n250-8BITMIME\r\n250 SIZE 10485760\r\n");
        } else if (upper.startsWith("MAIL FROM:")) {
          socket.data.from = /<([^>]*)>/.exec(line)?.[1] ?? "";
          socket.write("250 2.1.0 ok\r\n");
        } else if (upper.startsWith("RCPT TO:")) {
          socket.data.to.push(/<([^>]*)>/.exec(line)?.[1] ?? "");
          socket.write("250 2.1.5 ok\r\n");
        } else if (upper === "DATA") {
          socket.data.inData = true;
          socket.write("354 end with <CRLF>.<CRLF>\r\n");
        } else if (upper === "RSET") {
          socket.data.message = "";
          socket.data.from = "";
          socket.data.to = [];
          socket.write("250 2.0.0 reset\r\n");
        } else if (upper === "NOOP") {
          socket.write("250 2.0.0 ok\r\n");
        } else if (upper === "QUIT") {
          socket.write("221 2.0.0 bye\r\n");
          socket.end();
        } else {
          // AUTH is refused rather than ignored: a sink that pretends to authenticate
          // hides a broken configuration.
          socket.write("502 5.5.2 command not implemented\r\n");
        }
      }
    },
  },
});

const viewer = Bun.serve({
  hostname: BIND,
  port: HTTP_PORT,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      const items = listEnvelopes();
      const rows = items
        .map(
          (item) => `<tr>
            <td><a href="/m/${item.id}">${escapeHtml(item.subject)}</a></td>
            <td>${escapeHtml(item.to.join(", "))}</td>
            <td>${escapeHtml(item.from)}</td>
            <td><code>${escapeHtml(item.receivedAt)}</code></td>
            <td><a href="/raw/${item.id}">raw</a></td>
          </tr>`,
        )
        .join("");
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>Korrekt mail sink</title>
         <style>
           body { font: 16px/1.5 ui-monospace, monospace; margin: 2rem; background: #0a0a0a; color: #f5f5f5; }
           table { border-collapse: collapse; width: 100%; }
           th, td { border-bottom: 1px solid #333; padding: .5rem .6rem; text-align: left; }
           a { color: #ffe629; }
           code { color: #a3a3a3; }
         </style>
         <h1>Mail sink</h1>
         <p>${items.length} message${items.length === 1 ? "" : "s"} in <code>${escapeHtml(MAIL_DIR)}</code></p>
         <table><thead><tr><th>Subject</th><th>To</th><th>From</th><th>Received</th><th></th></tr></thead>
         <tbody>${rows}</tbody></table>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }

    const raw = /^\/raw\/([^/]+)$/.exec(url.pathname);
    if (raw?.[1]) {
      const envelope = envelopeFor(raw[1]);
      if (!envelope) return new Response("Not found\n", { status: 404 });
      return new Response(readFileSync(join(MAIL_DIR, envelope.file), "utf8"), {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    const message = /^\/m\/([^/]+)$/.exec(url.pathname);
    if (message?.[1]) {
      const envelope = envelopeFor(message[1]);
      if (!envelope) return new Response("Not found\n", { status: 404 });
      const body = readFileSync(join(MAIL_DIR, envelope.file), "utf8")
        .split("\r\n\r\n")
        .slice(1)
        .join("\r\n\r\n");
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>${escapeHtml(envelope.subject)}</title>
         <style>
           body { font: 16px/1.5 ui-monospace, monospace; margin: 2rem; background: #0a0a0a; color: #f5f5f5; }
           pre { white-space: pre-wrap; background: #111; padding: 1rem; border: 1px solid #333; }
           a { color: #ffe629; }
           code { color: #a3a3a3; }
         </style>
         <p><a href="/">← all messages</a></p>
         <h1>${escapeHtml(envelope.subject)}</h1>
         <p><code>to ${escapeHtml(envelope.to.join(", "))} · from ${escapeHtml(envelope.from)} · ${escapeHtml(envelope.receivedAt)}</code></p>
         <pre>${escapeHtml(body)}</pre>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }

    return new Response("Not found\n", { status: 404 });
  },
});

console.log(
  `mail sink: smtp://${BIND}:${SMTP_PORT} · viewer http://${BIND}:${HTTP_PORT} · ${MAIL_DIR}/`,
);

export { listener, viewer };
