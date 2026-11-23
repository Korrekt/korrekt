# 0024 — Uploaded files live in object storage

- **Status:** Accepted
- **Date:** 2026-11-21

## Implementation status

As of 2026-11-23 the code writes avatars, release assets and run artifacts under
`KORREKT_DATA_DIR` on the app's data volume (`avatarDir()`, `assetsDir()`, `runDir()`
in `src/store/`); there is no S3 client in the dependency tree. The volume is therefore
the third stateful thing beside the store and Enroute's objects, and a replica that
serves a download must mount it. The published documentation describes that reality and
points here rather than describing this decision as if it had shipped.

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
