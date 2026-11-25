import { afterEach, describe, expect, test } from "bun:test";
import { addressOf, buildMessage, dotStuff, parseSmtpUrl } from "../../src/mail/smtp";
import { cleanup } from "./fixtures";

afterEach(cleanup);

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
