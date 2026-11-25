import { describe, expect, test } from "bun:test";

import { capabilityActor } from "../../src/ci/capability";
import { decideAuthorize } from "../../src/enroute/hooks/authorize";
import {
  FORBIDDEN,
  NOW,
  OTHER_REPO,
  OWN_REPO,
  SECRET,
  answer,
  authorizeCall,
  bearer,
  capability,
  claim,
} from "./fixtures";

describe("a capability on the Git path (0046)", () => {
  const deps = { tokenSecret: SECRET, repoExists: () => true };

  test("clones the repository its job builds", async () => {
    const token = capability().token;
    expect(
      answer(await decideAuthorize(authorizeCall({ headers: bearer(token) }), deps, NOW)),
    ).toEqual({ kind: "granted", repoKey: OWN_REPO, actor: capabilityActor(claim()) });
  });

  test("may push its own repository — the refs are what pre_receive decides", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({ access: "ACCESS_WRITE", headers: bearer(token) }),
        deps,
        NOW,
      ),
    );
    // Authorize cannot see a refname; granting write here and judging the ref in the hook
    // is what makes a policy-gated CI push possible at all (0046).
    expect(result.kind).toBe("granted");
  });

  test("is refused on any other repository", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({
          repoPath: `${OTHER_REPO}.git`,
          access: "ACCESS_WRITE",
          headers: bearer(token),
        }),
        deps,
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("an unspecified access is refused rather than guessed at", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({ access: "ACCESS_UNSPECIFIED", headers: bearer(token) }),
        deps,
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("a group roster cannot widen it", async () => {
    const token = capability().token;
    const result = answer(
      await decideAuthorize(
        authorizeCall({ repoPath: `${OTHER_REPO}.git`, headers: bearer(token) }),
        {
          tokenSecret: SECRET,
          repoExists: () => true,
          accessFor: () => ({ writes: new Set(["acme"]), reads: new Set(["acme"]), admin: true }),
        },
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });
});
