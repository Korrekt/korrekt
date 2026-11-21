# 0002 — Everything runs in containers, image tags are pinned

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

The stack is the app plus Enroute plus a proxy plus, optionally, an identity
provider, a mail sink and runners. Enroute stores objects in S3-compatible
storage and has a storage format that a minor upgrade may change.

## Decision

Every component runs in a container. Every image tag is pinned in `compose.yaml`.
`latest` is never used, and Enroute is never installed on the host.

## Consequences

- An upgrade is a deliberate edit of a pinned tag, in a commit, with the
  previous value in history.
- The Enroute tag and the vendored protos in `proto/` are bumped together; a
  mismatch is a protocol error at runtime.
- Enroute's ports `8080` and `50051` are never published. It terminates no TLS
  and authenticates no API caller; both are the app's responsibility.
