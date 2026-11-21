# 0012 — Hook bodies are protobuf, decoded by hand

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute posts hooks as `application/x-protobuf`, signed over the exact bytes. A
protobuf runtime and codegen would keep field numbers in sync with `proto/`, at
the cost of a dependency and a build step in the one place where a decode error
means a denied push.

## Decision

The hook body is read once as bytes and decoded by a hand-written wire decoder
in `src/enroute/hooks/wire.ts`. No protobuf package, no codegen. Field numbers
come from the vendored protos and are updated with them.

## Consequences

- Zero dependencies on the security-critical path, and the decoder is tested
  against Enroute's published vector.
- Every contract change is a manual edit; the pinned Enroute tag and the protos
  must move together.
- A protobuf runtime remains the escape hatch if the contract outgrows a hand
  decoder.
