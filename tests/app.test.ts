import { describe, expect, test } from "bun:test";

import { app } from "../src/app";

describe("health", () => {
  test("GET /healthz answers", async () => {
    const res = await app.request("/healthz");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, service: "korrekt" });
  });
});

describe("enroute hooks", () => {
  // The endpoint must exist and must fail closed until it is implemented.
  // A 404 here would look like "route not mounted"; a 200 would silently
  // authorise every Git request in the cluster.
  test("POST /api/enroute/hooks fails closed", async () => {
    const res = await app.request("/api/enroute/hooks", {
      method: "POST",
      headers: { "content-type": "application/x-protobuf" },
      body: new Uint8Array([0x0a, 0x02, 0x08, 0x01]),
    });

    expect(res.status).toBe(500);
  });

  test("accepts binary bodies without parsing them as JSON", async () => {
    // Guards the D12 footgun: a handler that decodes JSON would reject this
    // with 400 before reaching the logic, so the status alone is the signal.
    const res = await app.request("/api/enroute/hooks", {
      method: "POST",
      headers: { "content-type": "application/x-protobuf" },
      body: new Uint8Array([0xff, 0xfe, 0x00, 0x01]),
    });

    expect(res.status).not.toBe(400);
  });
});
