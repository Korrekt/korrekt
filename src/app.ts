import { Hono } from "hono";

import { config } from "./config";
import type { AuthorizeDeps } from "./enroute/hooks/authorize";
import { decodeHookRequest } from "./enroute/hooks/codec";
import { dispatchHook } from "./enroute/hooks/dispatch";
import { createPublicKeyLoader } from "./enroute/hooks/keys";
import { verifyHookSignature } from "./enroute/hooks/signature";

export interface AppOptions {
  /** Exactly the `hooks.endpoint_url` Enroute is configured with. */
  hooksUrl: string;
  /** Returns the deployment public key, or undefined while it is unavailable. */
  getHookPublicKey: () => string | undefined | Promise<string | undefined>;
  /** Current time in Unix seconds. Injected so tests need no clock control. */
  now?: () => number;
  /** Authorisation policy inputs: the token secret, and repository existence. */
  authorize: AuthorizeDeps;
}

export function createApp(options: AppOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  /** Liveness probe. Deliberately not under /api. */
  app.get("/healthz", (c) => c.json({ ok: true, service: "korrekt" }));

  /**
   * Enroute hook endpoint (D12).
   *
   * One route for all four calls: the protobuf body selects the call, not the
   * URL, so a call added to the contract later asks us to mount nothing new.
   *
   * The body is read exactly once, as bytes, and those same bytes are used for
   * the digest check and (later) the decode. Parsing it as JSON or re-encoding
   * it would break the signature on every call.
   *
   * Everything here fails closed, and a failure takes the whole Git request
   * with it, which is why hooks stay disabled until this is right.
   */
  app.post("/api/enroute/hooks", async (c) => {
    const body = new Uint8Array(await c.req.arrayBuffer());

    const publicKeyPem = await options.getHookPublicKey();
    if (!publicKeyPem) {
      // Distinct from 401 on purpose: "I cannot check" is not "you are lying".
      console.error("[hooks] signing key unavailable; refusing the call");
      return c.text("hook signing key not configured\n", 500);
    }

    const result = await verifyHookSignature({
      endpointUrl: options.hooksUrl,
      headers: c.req.raw.headers,
      body,
      publicKeyPem,
      now: now(),
    });

    if (!result.ok) {
      console.warn(`[hooks] rejected: ${result.reason}`);
      return c.text("invalid hook signature\n", 401);
    }

    // The body selects the call, not the URL. A body that decodes to nothing
    // becomes an empty answer, which Enroute reads as "not implemented".
    const answer = dispatchHook(decodeHookRequest(body), {
      authorize: options.authorize,
      now: now(),
    });

    return new Response(answer, {
      status: 200,
      headers: { "content-type": "application/x-protobuf" },
    });
  });

  return app;
}

export const app = createApp({
  hooksUrl: config.hooksUrl,
  getHookPublicKey: createPublicKeyLoader(config.hookPublicKeyPath),
  authorize: { tokenSecret: config.tokenSecret },
});

export default app;
