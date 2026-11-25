import { describe, expect, test } from "bun:test";

import { Hono } from "hono";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { createIdentityPublicRouter } from "../../src/api/v3/identity";
import { createSessionService } from "../../src/auth/session";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { RepositoryRegistry } from "../../src/enroute/api/registry";
import { attachIdentity } from "../../src/identity/registry";
import { createIdentityService } from "../../src/identity/service";
import { createMemoryIdentityStore } from "../../src/identity/store";
import { createJsonlStore } from "../../src/store/store";
import { NOW, ORIGIN, dirs, provider, refusal, setup, stores } from "./fixtures";

describe("providers: the rows", () => {
  test("several providers coexist and the secret never leaves in a view", async () => {
    const { service } = setup();
    await service.saveProvider(provider());
    await service.saveProvider(
      provider({ id: "entra", name: "Entra", issuer: "https://login.example" }),
    );

    const listed = await service.listProviders();
    expect(listed.map((entry) => entry.id)).toEqual(["entra", "okta"]);
    for (const view of listed) {
      expect(view.hasSecret).toBe(true);
      expect((view as unknown as Record<string, unknown>).clientSecret).toBeUndefined();
    }
    expect((await service.provider("okta"))?.clientSecret).toBe("s3cret");
  });

  test("an update keeps the existing secret when none is supplied", async () => {
    const { service } = setup();
    await service.saveProvider(provider());
    await service.saveProvider({ ...provider(), clientSecret: undefined, name: "Okta renamed" });
    const record = await service.provider("okta");
    expect(record?.name).toBe("Okta renamed");
    expect(record?.clientSecret).toBe("s3cret");
  });

  test("invalid provider input is refused rather than stored", async () => {
    const { service } = setup();
    const noName = await refusal(service.saveProvider(provider({ name: " " })));
    expect(noName.code).toBe("invalid_provider");
    const noIssuer = await refusal(service.saveProvider(provider({ issuer: "not a url" })));
    expect(noIssuer.code).toBe("invalid_provider");
    const noClient = await refusal(service.saveProvider(provider({ clientId: "" })));
    expect(noClient.code).toBe("invalid_provider");
  });

  test("the single-provider environment record is created once, only when no rows exist", async () => {
    const { service } = setup();
    const legacy = await service.ensureLegacyProvider({
      issuer: "https://idp.example",
      clientId: "env-client",
      clientSecret: "env-secret",
      groupsClaim: "roles",
    });
    expect(legacy?.id).toBe("default");
    expect(legacy?.groupsClaim).toBe("roles");

    const again = await service.ensureLegacyProvider({
      issuer: "https://other.example",
      clientId: "other",
    });
    expect(again?.issuer).toBe("https://idp.example");

    await service.saveProvider(provider());
    // The environment's record is idempotent; a second, different config does not
    // replace it behind the administrator's back.
    const still = await service.ensureLegacyProvider({
      issuer: "https://third.example",
      clientId: "x",
    });
    expect(still?.issuer).toBe("https://idp.example");
    expect((await service.listProviders()).map((entry) => entry.id)).toEqual(["default", "okta"]);
  });

  test("the per-provider sign-in URL carries that provider's callback and PKCE", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-providers-oidc-"));
    dirs.push(dataDir);
    const store = createJsonlStore({ dataDir, lock: false });
    stores.push(store);
    const discovery = {
      issuer: "https://idp.example",
      authorization_endpoint: "https://idp.example/authorize",
      token_endpoint: "https://idp.example/token",
      jwks_uri: "https://idp.example/jwks",
    };
    const fakeFetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://idp.example/.well-known/openid-configuration") {
        return new Response(JSON.stringify(discovery), {
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const service = createIdentityService({
      store,
      identity: createMemoryIdentityStore(),
      now: () => NOW,
      publicUrl: ORIGIN,
      oidc: { fetch: fakeFetch },
    });
    await service.saveProvider(provider());
    attachIdentity(store, service);

    const deps = {
      enroute: {} as EnrouteClient,
      store,
      registry: {} as RepositoryRegistry,
      publicUrl: ORIGIN,
      apiBaseUrl: `${ORIGIN}/api/v3`,
      ghesVersion: "3.13.0",
      tokenSecret: "token-secret",
      now: () => NOW,
      session: createSessionService({ secret: "session-secret", publicUrl: ORIGIN }),
    } as ApiDeps;
    const app = new Hono();
    app.route("/auth", createIdentityPublicRouter(deps));

    const response = await app.request("/auth/oidc/okta", { redirect: "manual" });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") as string);
    expect(location.origin).toBe("https://idp.example");
    expect(location.searchParams.get("client_id")).toBe("korrekt-client");
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/oidc/okta/callback`);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("state")).toBeTruthy();
    expect(response.headers.get("set-cookie")).toContain("korrekt_identity_oidc=");
  });

  test("each provider gets its own callback address", async () => {
    const { service } = setup();
    await service.saveProvider(provider());
    const record = await service.provider("okta");
    const oidc = service.oidcFor(record as NonNullable<typeof record>);
    expect(oidc.redirectUri).toBe(`${ORIGIN}/auth/oidc/okta/callback`);
  });
});
