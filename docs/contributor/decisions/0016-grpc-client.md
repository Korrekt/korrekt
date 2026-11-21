# 0016 — The Enroute API client is hand-rolled on `node:http2`

- **Status:** Accepted
- **Date:** 2026-11-21

## Context

Enroute's control API is gRPC. Bun ships no gRPC client. A unary call is an
HTTP/2 POST with a five-byte length-prefixed message and its status in trailers;
the hard part, protobuf, is already written and tested here.

## Decision

Korrekt speaks gRPC through its own client in `src/enroute/grpc/`: HTTP/2
request, message framing, `grpc-status` / `grpc-message` trailers, deadlines, and
the existing codec. No `@grpc/grpc-js`, no reflection, no generated code.

## Consequences

- Framing, deadline handling and status mapping are ours; each is covered by
  tests, and server streaming is added only where a call needs it.
- Every new RPC is a small explicit addition, with field numbers from `proto/`.
- The API's port `50051` is never published outside the compose network.
