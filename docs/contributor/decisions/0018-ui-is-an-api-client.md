# 0018 — The web UI is a client of the public API

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

A UI with privileged access to storage drifts from the API: it shows things no
client can fetch and does things no client can do, and the API stops being
proven by daily use.

## Decision

Every page obtains data by calling the public REST handlers in-process with the
user's session. No page reads the store directly. Where the UI needs data, the
API gains an endpoint.

## Consequences

- Admin diagnostics need real admin-only endpoints rather than a side door.
- A feature that works in the UI is proof that it works for `gh`, scripts and
  editors.
- Composed pages pay for several handler calls instead of one query; that cost is
  accepted until a measurement says otherwise.
