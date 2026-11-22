# 0025 — Webhook delivery is queued, signed and inspectable

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A slow subscriber must not make a push slow, and a failed delivery must be
inspectable. A single best-effort attempt gives neither retries nor a record.

## Decision

Webhooks are repository records with a URL, an event filter and a signing
secret. Delivery is a durable queue in the store with retries and exponential
backoff; each attempt is recorded and can be inspected and redelivered. Payloads
are HMAC-signed over the exact bytes sent. Targets resolving to loopback or
private ranges are refused unless the operator opts in, and redirects are not
followed.

## Consequences

- Retries are bounded; a `5xx` from a receiver is still retried, unlike mail,
  because the receiver is usually a service that will come back.
- The secret is stored encrypted, because the HMAC needs plaintext per delivery.
- The delivery log is the first thing an operator asks about, so it has a page.
- A commit Korrekt makes itself — a merge, or a file written through the contents
  API — emits the same `push` event a client push does. Enroute's `CreateCommit`
  runs no `post_receive`, so nothing else would announce it.
