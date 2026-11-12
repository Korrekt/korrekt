import { describe, expect, test } from "bun:test";

import { concat, lengthDelimited, text } from "./proto";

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

/**
 * Sign a request with a freshly generated Ed25519 key.
 *
 * The published vector cannot serve here: it is a signature over the bytes
 * "hello", and this test needs a real protobuf body. Signing our own is still
 * honest — the vector tests in tests/signature.test.ts are what prove the
 * verifier, and this only proves the route is wired to it.
 */
async function selfSigned(body: Uint8Array) {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const publicKeyPem = `-----BEGIN PUBLIC KEY-----\n${spki.toBase64()}\n-----END PUBLIC KEY-----`;

  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const keyid = new Bun.CryptoHasher("sha256")
    .update(`{"crv":"Ed25519","kty":"OKP","x":"${jwk.x}"}`)
    .digest("base64url");

  const digest = `sha-256=:${new Bun.CryptoHasher("sha256").update(body).digest("base64")}:`;
  const params =
    `("@method" "@authority" "@path" "content-digest")` +
    `;created=${VECTOR.created};keyid="${keyid}"`;

  const url = new URL(VECTOR.endpointUrl);
  const base = [
    `"@method": POST`,
    `"@authority": ${url.host}`,
    `"@path": ${url.pathname}`,
    `"content-digest": ${digest}`,
    `"@signature-params": ${params}`,
  ].join("\n");

  const signature = new Uint8Array(
    await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(base)),
  );

  return {
    publicKeyPem,
    headers: new Headers({
      "content-type": "application/x-protobuf",
      "content-digest": digest,
      "signature-input": `sig1=${params}`,
      signature: `sig1=:${signature.toBase64()}:`,
    }),
  };
}

function appWithKey() {
  return createApp({
    hooksUrl: VECTOR.endpointUrl,
    getHookPublicKey: () => VECTOR.publicKeyPem,
    now: () => VECTOR.created,
    authorize: { tokenSecret: "test-secret" },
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

  test("accepts a correctly signed request and answers a protobuf refusal", async () => {
    // A real HookRequest: authorize(repo_path = "acme/widgets.git") with no
    // credential, so the answer is a challenge rather than a grant.
    const body = concat(lengthDelimited(1, concat(text(1, "acme/widgets.git"))));
    const signed = await selfSigned(body);

    const app = createApp({
      hooksUrl: VECTOR.endpointUrl,
      getHookPublicKey: () => signed.publicKeyPem,
      now: () => VECTOR.created,
      authorize: { tokenSecret: "test-secret" },
    });

    const res = await app.request("/api/enroute/hooks", {
      method: "POST",
      headers: signed.headers,
      body,
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-protobuf");
    // A refusal is a field inside a 200, never a status code.
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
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
      authorize: { tokenSecret: "test-secret" },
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
