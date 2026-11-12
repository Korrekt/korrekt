import { describe, expect, test } from "bun:test";

import { createApp } from "../src/app";

/** The published Enroute test vector, as in tests/signature.test.ts. */
const VECTOR = {
  publicKeyPem: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAJrQLj5P/89iXES9+vFgrIy29clF9CC/oPPsw3c5D0bs=
-----END PUBLIC KEY-----`,
  keyid: "poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U",
  created: 1700000000,
  digest: "sha-256=:LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=:",
  signature:
    "sig1=:rZK1LaKQdmo1Sq9YvFhmnooiI81NeGj9dSHXwST7R7bVCP5QUJar7zjc1gRqFKLWzxeCj1syqPMmJGFyszwcAw==:",
  endpointUrl: "http://forge.example.com/enroute/hooks",
} as const;

const signedHeaders = () =>
  new Headers({
    "content-type": "application/x-protobuf",
    "content-digest": VECTOR.digest,
    "signature-input":
      `sig1=("@method" "@authority" "@path" "content-digest")` +
      `;created=${VECTOR.created};keyid="${VECTOR.keyid}"`,
    signature: VECTOR.signature,
  });

const hello = () => new TextEncoder().encode("hello");

function appWithKey() {
  return createApp({
    hooksUrl: VECTOR.endpointUrl,
    getHookPublicKey: () => VECTOR.publicKeyPem,
    now: () => VECTOR.created,
  });
}

describe("health", () => {
  test("GET /healthz answers", async () => {
    const res = await appWithKey().request("/healthz");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "korrekt" });
  });
});

describe("hook route", () => {
  test("answers 401 to an unsigned request", async () => {
    const res = await appWithKey().request("/api/enroute/hooks", {
      method: "POST",
      headers: { "content-type": "application/x-protobuf" },
      body: hello(),
    });

    expect(res.status).toBe(401);
  });

  test("accepts a correctly signed request and answers an empty HookResponse", async () => {
    const res = await appWithKey().request("/api/enroute/hooks", {
      method: "POST",
      headers: signedHeaders(),
      body: hello(),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-protobuf");
    // An empty answer is deliberate: "not implemented", which makes Enroute
    // refuse the Git request rather than guess.
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  test("refuses a valid signature whose body was swapped", async () => {
    const res = await appWithKey().request("/api/enroute/hooks", {
      method: "POST",
      headers: signedHeaders(),
      body: new TextEncoder().encode("hellO"),
    });

    expect(res.status).toBe(401);
  });

  test("answers 500 when the signing key is not available yet", async () => {
    const app = createApp({
      hooksUrl: VECTOR.endpointUrl,
      getHookPublicKey: () => undefined,
      now: () => VECTOR.created,
    });

    const res = await app.request("/api/enroute/hooks", {
      method: "POST",
      headers: signedHeaders(),
      body: hello(),
    });

    // Distinct from 401 on purpose: "I cannot check" is not "you are lying".
    expect(res.status).toBe(500);
  });
});
