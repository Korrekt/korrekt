# 0024 — Uploaded files live in object storage

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Release assets, uploaded avatars and attachments have to live somewhere. A
replica's disk ties a file to a disposable node. A store row would push every
upload through the Raft log.

## Decision

Files are objects in S3-compatible storage, in Korrekt's own bucket or prefix,
using the same endpoint Enroute uses. Replicas hold no file state.

## Consequences

- Any replica can serve any file; losing a node loses nothing.
- Backup is the object store plus a store snapshot, both off-host.
- Avatar uploads are re-encoded before storage (see
  [0061](0061-avatars.md)), so what is stored is always an image we produced.
