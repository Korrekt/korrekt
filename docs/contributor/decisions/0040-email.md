# 0040 — Email is an outbox drained by any replica

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A relay that is down must delay notifications, never fail the comment that caused
one, and a request that waits on a socket is a request that times out.

## Decision

Email is an outbox table. Any replica holding a lease drains it. The SMTP client
is written on `node:net`/`node:tls` — EHLO, STARTTLS, AUTH, MAIL, RCPT, DATA — with
no dependency. Retries are bounded, and a permanent `5xx` is never retried. A
development sink ships for testing, bound to loopback.

## Consequences

- Sending is decoupled from the mutation that caused it.
- The delivery log is a page, because "did it send" is the only question anyone
  asks of it.
- Port 25 is never used: it needs root and is usually the workstation's own MTA.
