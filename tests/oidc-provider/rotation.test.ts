import { afterEach, describe, expect, test } from "bun:test";
import { createOidcProvider } from "../../src/auth/oidc-provider";
import { verifyJwt } from "../../src/auth/jwt";
import {
  SECRET,
  NOW,
  ISSUER,
  REPO,
  SHA,
  cleanup,
  signingKey,
  appWith,
  fixture,
  jwks,
  mintRequest,
} from "./fixtures";

afterEach(cleanup);

describe("signing key rotation (0047)", () => {
  test("the new key signs, the old key keeps verifying until it is removed", async () => {
    const base = await fixture();
    const oldKey = await signingKey();
    const newKey = await signingKey();

    const before = appWith(base, [oldKey.pem]);
    const rotated = appWith(base, [newKey.pem, oldKey.pem]);

    const oldToken = (await (
      await mintRequest(before, base.capability, { audience: "vault.example" })
    ).json()) as { value: string };

    // Step 1 of the documented rotation: both keys are published, the new one signs. A
    // token minted before the rotation still verifies, which is why the old key stays.
    expect((await jwks(rotated)).keys).toHaveLength(2);
    expect(
      (
        await verifyJwt(oldToken.value, {
          issuer: ISSUER,
          audience: "vault.example",
          jwks: await jwks(rotated),
          now: NOW,
        })
      ).ok,
    ).toBe(true);

    // New tokens carry the new key's `kid`, which is the first published entry.
    const provider = createOidcProvider({
      issuer: ISSUER,
      signingKeys: [newKey.pem, oldKey.pem],
      store: base.store,
      tokenSecret: SECRET,
      now: () => NOW,
    });
    const minted = await provider.mint({
      capability: {
        repo: REPO,
        sha: SHA,
        ref: "refs/heads/main",
        refProtected: true,
        pipeline: "run-1",
        pipelineNumber: 1,
        job: "job-1",
        jobName: "build",
      },
      audience: "vault.example",
    });
    const published = (await jwks(rotated)).keys as Array<Record<string, unknown>>;
    const oldKid = (await jwks(rotated)).keys.find((key) => key.x === oldKey.publicJwk.x)?.kid as
      string | undefined;
    expect(minted.kid).toBe(published[0]?.kid as string);
    expect(oldKid).toBeDefined();
    expect(minted.kid).not.toBe(oldKid);

    // Step 3, once the old tokens have expired: the old key is removed, and a verifier
    // that has only the new set can no longer accept the old token.
    const after = appWith(base, [newKey.pem]);
    const result = await verifyJwt(oldToken.value, {
      issuer: ISSUER,
      audience: "vault.example",
      jwks: await jwks(after),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("no matching key");
  });
});
