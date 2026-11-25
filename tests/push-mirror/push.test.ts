import { afterEach, describe, expect, test } from "bun:test";
import { runDueMirrors } from "../../src/api/v3/mirror";
import { NOW, REPO, UPSTREAM, cleanup, harness, json, configurePush } from "./fixtures";

afterEach(cleanup);

describe("push mirrors (0048)", () => {
  test("refuses to store a credential when encryption is not configured", async () => {
    const harnessed = await harness({ withWebhooks: false });
    const response = await configurePush(harnessed);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("Credential encryption is not configured");

    // Without credentials the configuration is still storable for a public upstream.
    const anonymous = await configurePush(harnessed, { credentials: null });
    expect(anonymous.status).toBe(200);
    expect((await json(anonymous)).has_credentials).toBe(false);
  });

  test("each direction has its own trigger and the other one is refused", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    const fetch = await harnessed.request(`/api/v3/repos/${REPO}/mirror/fetch`, {
      method: "POST",
    });
    expect(fetch.status).toBe(409);
    expect(await fetch.text()).toContain("push mirror");

    const pull = await harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
      method: "DELETE",
    });
    expect(pull.status).toBe(204);
    const configuredPull = await harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
      method: "PUT",
      body: JSON.stringify({ upstream: UPSTREAM, prefixes: ["refs/heads/"] }),
    });
    expect(configuredPull.status).toBe(200);

    const push = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(push.status).toBe(409);
    expect(await push.text()).toContain("pull mirror");
  });

  test("the timer pushes a push mirror instead of fetching from it", async () => {
    const harnessed = await harness();
    await configurePush(harnessed);

    const outcomes = await runDueMirrors({
      enroute: harnessed.enroute,
      store: harnessed.store,
      now: () => NOW,
      openCredential: (ciphertext) => harnessed.webhooks!.openMirrorCredential(ciphertext),
    });

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe("ok");
    expect(harnessed.calls).toHaveLength(1);
    // A push mirror never calls FetchFromRemote: that would make the upstream the source
    // of truth and undo the push on the next tick.
    expect(harnessed.fetchCalls).toHaveLength(0);
  });

  test("a push mirror leaves the repository writable, unlike a pull mirror", async () => {
    // The copy the authorize hook returns names the upstream of a pull mirror; a push
    // mirror must never be read-only. `mirrorJson` is the state the UI and API read, so
    // this is where the distinction is asserted without a live hook.
    const harnessed = await harness();
    await configurePush(harnessed);
    const state = await json(await harnessed.request(`/api/v3/repos/${REPO}/mirror`));
    expect(state.read_only).toBe(false);
    expect(state.direction).toBe("push");
  });
});
