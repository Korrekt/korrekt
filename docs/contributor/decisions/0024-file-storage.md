# 0024 — Uploaded files live in object storage

- **Status:** Accepted
- **Date:** 2026-11-21

## Implementation status

Implemented on 2026-11-25. `src/store/objects.ts` is the interface the routes use;
`DiskObjectStore` keeps the pre-0024 layout on the data volume, and `S3ObjectStore`
(`src/store/s3.ts`) speaks SigV4 with header signing, multipart uploads above 64 MiB and
prefix deletion, tested against the published signing example and against a real gateway.
`configuredObjectStore()` chooses between them from `KORREKT_S3_*`; a deployment with no
bucket keeps the single-node shape and the log says so.

Reads are streamed through the app, never presigned: a presigned URL would outlive the
session that was allowed to have it. Job logs are chunk objects (0079's append path): one
object per append, counted by the job record, so no replica shares a volume to serve a
run page.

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
