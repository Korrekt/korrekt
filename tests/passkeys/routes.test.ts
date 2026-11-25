import { describe, expect, test } from "bun:test";

import { Hono } from "hono";
import { registerIdentityRoutes } from "../../src/api/v3/identity";
import type { ApiDeps, ApiEnv } from "../../src/api/v3/helpers";
import { createSessionService } from "../../src/auth/session";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { RepositoryRegistry } from "../../src/enroute/api/registry";
import { attachIdentity } from "../../src/identity/registry";
import { ORIGIN, RP_ID, setup } from "./fixtures";

describe("passkeys: routes", () => {
  test("the authenticated route returns browser-ready creation options", async () => {
    const { store, service, clock } = setup();
    attachIdentity(store, service);
    const deps: ApiDeps = {
      enroute: {} as EnrouteClient,
      store,
      registry: {} as RepositoryRegistry,
      publicUrl: ORIGIN,
      apiBaseUrl: `${ORIGIN}/api/v3`,
      ghesVersion: "3.13.0",
      tokenSecret: "token-secret",
      now: () => clock.now,
      session: createSessionService({ secret: "session-secret", publicUrl: ORIGIN }),
    };
    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      c.set("claims", {
        sub: "local:alice",
        login: "alice",
        groups: [],
        iat: clock.now,
        exp: clock.now + 3600,
      });
      await next();
    });
    registerIdentityRoutes(api, deps);

    const response = await api.request("/user/passkeys/options", { method: "POST" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      challengeId: string;
      options: { publicKey: { rp: { id: string }; pubKeyCredParams: Array<{ alg: number }> } };
    };
    expect(body.challengeId).toBeTruthy();
    expect(body.options.publicKey.rp.id).toBe(RP_ID);
    expect(body.options.publicKey.pubKeyCredParams.map((entry) => entry.alg)).toEqual([
      -7, -257, -8,
    ]);

    const listed = await api.request("/user/passkeys");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ passkeys: [] });
  });
});
