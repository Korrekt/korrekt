import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, token, ADMIN, fixture } from "./fixtures";

afterEach(cleanup);

describe("admin diagnostics", () => {
  test("an administrator sees schema, queues and store health", async () => {
    const { api } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/diagnostics", {
        headers: { authorization: `Bearer ${token(ADMIN)}` },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      schema: { stored: number | null; corruption: string | null };
      queues: unknown[];
      store: unknown;
    };
    // The JSONL double has no schema to report; the shape is what the console reads.
    expect(body.schema.corruption).toBeNull();
    expect(Array.isArray(body.queues)).toBe(true);
    expect("stored" in body.schema).toBe(true);
  });

  test("nobody else can read it", async () => {
    const { api } = await fixture();
    const response = await api.request(
      new Request("http://api.github.localhost/admin/diagnostics", {
        headers: { authorization: `Bearer ${token(["korrekt:acme:read"])}` },
      }),
    );
    expect(response.status).toBe(404);
  });
});
