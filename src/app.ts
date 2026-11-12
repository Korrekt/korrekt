import { Hono } from "hono";

/**
 * The whole HTTP surface of Korrekt.
 *
 * One process, one `app.fetch`. Hono handlers take and return standard
 * Request/Response objects, which is the vocabulary the Enroute and GitHub
 * references already use — see docs/0001-architecture.md D15.
 */
export const app = new Hono();

/**
 * Liveness probe. Deliberately not under /api.
 */
app.get("/healthz", (c) => c.json({ ok: true, service: "korrekt" }));

/**
 * Enroute hook endpoint (D12).
 *
 * Fails closed on purpose: Enroute calls this for every Git request once hooks
 * are enabled, and any non-200 fails the request. That is the correct behaviour
 * while the handler is unimplemented, and it is why hooks stay disabled until
 * Phase 0.5 is green.
 *
 * The body is binary protobuf and the signature covers the exact bytes that
 * arrived. The real implementation must therefore start with
 *
 *     const raw = new Uint8Array(await c.req.arrayBuffer());
 *
 * and use those same bytes for both the digest check and the decode. Reaching
 * for `c.req.json()` here breaks every call, silently.
 *
 * Verification must use the authority and path of ENROUTE_HOOKS_URL, not the
 * arriving Host header.
 */
app.post("/api/enroute/hooks", (c) =>
  c.text("enroute hook handler not implemented\n", 500),
);

export default app;
