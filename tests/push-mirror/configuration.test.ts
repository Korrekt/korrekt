import { afterEach, describe, expect, test } from "bun:test";
import type { PushRefSpec } from "../../src/enroute/api/client";
import { REPO, UPSTREAM, PASSWORD, cleanup, harness, json, configurePush } from "./fixtures";

afterEach(cleanup);

describe("push mirrors (0048)", () => {
  test("records an explicit ref list, force off, and never returns the credential", async () => {
    const harnessed = await harness();
    const response = await configurePush(harnessed);
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.direction).toBe("push");
    expect(body.upstream).toBe(UPSTREAM);
    expect(body.refs).toEqual([{ source: "refs/heads/main", destination: "refs/heads/main" }]);
    expect(body.force).toBe(false);
    expect(body.has_credentials).toBe(true);
    // A push mirror is the source of truth for its own repository.
    expect(body.read_only).toBe(false);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);

    const record = (await harnessed.mirror())!;
    expect(record.direction).toBe("push");
    expect(record.prefixes).toEqual([]);
    expect(record.refs).toEqual([{ source: "refs/heads/main" }]);
    expect(record.force).toBe(false);
    expect(record.credentials).toBeUndefined();
    // Ciphertext is not the plaintext, and the record never carries the plaintext at all.
    expect(record.credentialsCiphertext).toBeDefined();
    expect(JSON.stringify(record)).not.toContain(PASSWORD);

    const read = await harnessed.request(`/api/v3/repos/${REPO}/mirror`);
    const readBody = await read.text();
    expect(readBody).not.toContain(PASSWORD);
    expect(JSON.parse(readBody).has_credentials).toBe(true);
  });

  test("pushes the configured refs with the decrypted credential", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    const response = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(response.status).toBe(200);

    expect(harnessed.calls).toHaveLength(1);
    const call = harnessed.calls[0]!;
    expect(call.upstream).toBe(UPSTREAM);
    expect(call.refs).toEqual([{ source: "refs/heads/main", force: false }]);
    expect(call.credentials).toEqual({ token: PASSWORD });
    expect(call.atomic).toBe(false);

    const body = await json(response);
    expect(body.outcome.status).toBe("ok");
  });

  test("refuses a non-fast-forward without force instead of overwriting the remote", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    const refused = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(refused.status).toBe(200);

    const body = await json(refused);
    expect(body.outcome.rejected).toEqual([
      {
        ref: "refs/heads/main",
        message: "the remote holds commits this repository does not; not a fast-forward",
      },
    ]);
    expect(body.outcome.changed).toEqual([]);
    // Nothing on the remote moved.
    expect(harnessed.remote.head).toBe("remote-only-commit");
    expect(harnessed.calls[0]?.refs.every((ref: PushRefSpec) => ref.force === false)).toBe(true);

    const record = (await harnessed.mirror())!;
    expect(record.lastRun?.rejected).toHaveLength(1);
  });

  test("force is a separate, acknowledged setting and then the ref moves", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    // Force alone is refused: it discards what only the remote holds.
    const unacknowledged = await configurePush(harnessed, { force: true });
    expect(unacknowledged.status).toBe(422);
    expect(await unacknowledged.text()).toContain("acknowledge_force");
    expect((await harnessed.mirror())?.force).toBe(false);

    const acknowledged = await configurePush(harnessed, {
      force: true,
      acknowledge_force: true,
    });
    expect(acknowledged.status).toBe(200);
    expect((await json(acknowledged)).force).toBe(true);

    const pushed = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(pushed.status).toBe(200);
    expect((await json(pushed)).outcome.changed).toEqual([
      { ref: "refs/heads/main", change: "updated" },
    ]);
    expect(harnessed.remote.head).toBe("local-commit");
    expect(harnessed.calls[0]?.refs[0]?.force).toBe(true);
  });

  test("destructive or ambiguous configurations are refused loudly", async () => {
    const harnessed = await harness();

    const empty = await configurePush(harnessed, { refs: [] });
    expect(empty.status).toBe(422);
    expect(await empty.text()).toContain("at least one ref");

    const missing = await configurePush(harnessed, { refs: undefined });
    expect(missing.status).toBe(422);
    expect(await missing.text()).toContain("explicit refs list");

    const wildcard = await configurePush(harnessed, { refs: ["refs/heads/*"] });
    expect(wildcard.status).toBe(422);
    expect(await wildcard.text()).toContain("not a valid ref name");

    // An empty source is the contract's delete form; a mirror pushes content.
    const deletion = await configurePush(harnessed, {
      refs: [{ source: "", destination: "refs/heads/main" }],
    });
    expect(deletion.status).toBe(422);
    expect(await deletion.text()).toContain("delete a ref on the remote");

    const prefixes = await configurePush(harnessed, { prefixes: ["refs/heads/"] });
    expect(prefixes.status).toBe(422);
    expect(await prefixes.text()).toContain("refs, not prefixes");

    const duplicate = await configurePush(harnessed, {
      refs: [
        { source: "refs/heads/main", destination: "refs/heads/prod" },
        { source: "refs/heads/develop", destination: "refs/heads/prod" },
      ],
    });
    expect(duplicate.status).toBe(422);
    expect(await duplicate.text()).toContain("may appear once");

    // Nothing was written by any refused attempt.
    expect(await harnessed.mirror()).toBeUndefined();
  });

  test("changing direction in place is refused rather than silently inverting the mirror", async () => {
    const harnessed = await harness();
    const pull = await harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
      method: "PUT",
      body: JSON.stringify({ upstream: UPSTREAM, prefixes: ["refs/heads/"] }),
    });
    expect(pull.status).toBe(200);

    const push = await configurePush(harnessed);
    expect(push.status).toBe(422);
    expect(await push.text()).toContain("Remove it");
    expect((await harnessed.mirror())?.direction).toBeUndefined();
  });
});
