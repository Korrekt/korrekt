import { afterEach, describe, expect, test } from "bun:test";
import { MIRROR_TICK_SECONDS, runDueMirrors } from "../../src/api/v3/mirror";
import type { EnrouteClient, FetchFromRemoteInput } from "../../src/enroute/api/client";
import { NOW, cleanup, harness, CONFIGURE } from "./fixtures";

afterEach(cleanup);

describe("pull mirroring (D44)", () => {
  test("the timer fetches only what is due, and a fetch leaves the project untouched", async () => {
    const { request, store, calls } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, interval_seconds: 3600 }),
    });

    const deps = {
      enroute: {
        fetchFromRemote: async (input: FetchFromRemoteInput) => {
          calls.push(input);
          return [{ ref: "refs/heads/main", status: "STATUS_UPDATED" as const }];
        },
      } as unknown as EnrouteClient,
      store,
      now: () => NOW,
    };

    // Configured and never run: due immediately, so setting a mirror and waiting a minute is
    // enough to learn whether it works.
    expect(await runDueMirrors(deps)).toHaveLength(1);
    // Just ran, and the interval is an hour.
    expect(await runDueMirrors(deps)).toHaveLength(0);
    expect(calls).toHaveLength(1);

    // A fetch is not a person editing: `updatedAt` is still the project's own timestamp.
    expect((await store.repositories.get("acme/widgets"))?.updatedAt).toBe(NOW);
  });

  test("clearing a mirror stops the fetch and the record carries no upstream", async () => {
    const { request, mirror } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    const cleared = await request("/api/v3/repos/acme/widgets/mirror", { method: "DELETE" });
    expect(cleared.status).toBe(204);
    expect(await mirror()).toBeUndefined();

    const state = await request("/api/v3/repos/acme/widgets/mirror");
    expect(state.status).toBe(404);
  });

  test("a mirror that is not configured cannot be triggered", async () => {
    const { request } = await harness();
    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(409);
  });

  test("an invalid configuration is refused where it is typed", async () => {
    const { request, mirror } = await harness();

    const badUrl = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, upstream: "ssh://git@example.com/acme/widgets.git" }),
    });
    expect(badUrl.status).toBe(422);

    const withPassword = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, upstream: "https://user:pw@example.com/a.git" }),
    });
    expect(withPassword.status).toBe(422);

    const emptyPrefixes = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, prefixes: [] }),
    });
    expect(emptyPrefixes.status).toBe(422);

    expect(await mirror()).toBeUndefined();
  });

  test("the timer tick is a minute", () => {
    // The number index.ts wires its timer with; the per-mirror interval decides what runs.
    expect(MIRROR_TICK_SECONDS).toBe(60);
  });
});
