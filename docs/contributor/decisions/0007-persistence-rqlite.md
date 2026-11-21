# 0007 — Persistence is rqlite

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

The earlier design used append-only JSONL files with an in-memory projection,
which required exactly one writer process. Korrekt must run as disposable,
traffic-routable replicas behind a load balancer, with no single writer and no
node whose disk matters. Git data already lives in object storage via Enroute;
identity, policy and review state do not.

Enroute is not a database: no rows, no transactions across keys, no sequences.
A relational store is therefore required. Managed Postgres was rejected as an
operational dependency; rqlite and libSQL/sqld were the candidates.

## Decision

The store is **rqlite**: SQLite replicated by Raft.

- Any replica may serve any request; none holds unique state.
- **Migrations** are ordered SQL files applied on boot by whichever replica wins
  a schema lock; every replica refuses to serve until the stored schema version
  equals its own.
- **Read consistency is split**: sessions, tokens, permissions and account state
  are read from the leader with strong consistency; lists, issues and search may
  be served stale by any node.
- **Writes go direct** — one write per request. Batching is added only if a
  measurement demands it.
- **Backups** are scheduled rqlite snapshots to S3, restored into a fresh
  cluster.

## Consequences

- Writes serialise through the Raft leader: hundreds to low thousands per
  second, not tens of thousands. Reads scale with followers.
- A rolling deploy with two schema versions is refused rather than half-applied.
- The old JSONL files and their writer lock are removed; `scripts/backup.ts` and
  `restore.ts` are rewritten around snapshots.
