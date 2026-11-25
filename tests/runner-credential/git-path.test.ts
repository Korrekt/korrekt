import { describe, expect, test } from "bun:test";

import { decideAuthorize } from "../../src/enroute/hooks/authorize";
import {
  FORBIDDEN,
  NOW,
  OTHER_REPO,
  OWN_REPO,
  SECRET,
  answer,
  bearer,
  call,
  personToken,
  runnerToken,
} from "./fixtures";

describe("a runner credential on the Git path (D43)", () => {
  const deps = { tokenSecret: SECRET, repoExists: () => true };

  test("reads the one repository its claim names", async () => {
    const result = answer(
      await decideAuthorize(call({ headers: bearer(runnerToken()) }), deps, NOW),
    );

    expect(result).toEqual({
      kind: "granted",
      repoKey: OWN_REPO,
      actor: `runner:${OWN_REPO}`,
    });
  });

  test("is refused on any other repository, authenticated or not", async () => {
    const result = answer(
      await decideAuthorize(
        call({ repoPath: `${OTHER_REPO}.git`, headers: bearer(runnerToken()) }),
        deps,
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("cannot push, which is what stops a worker rewriting the source it tests", async () => {
    // `ACCESS_WRITE` is `receive-pack`: the ref advertisement and the push itself.
    const result = answer(
      await decideAuthorize(
        call({ access: "ACCESS_WRITE", headers: bearer(runnerToken()) }),
        deps,
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("an unspecified access is refused rather than guessed at", async () => {
    const result = answer(
      await decideAuthorize(
        call({ access: "ACCESS_UNSPECIFIED", headers: bearer(runnerToken()) }),
        deps,
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("a stored group roster cannot widen a runner credential", async () => {
    const result = answer(
      await decideAuthorize(
        call({ repoPath: `${OTHER_REPO}.git`, headers: bearer(runnerToken()) }),
        {
          tokenSecret: SECRET,
          repoExists: () => true,
          accessFor: () => ({
            writes: new Set(["acme"]),
            reads: new Set(["acme"]),
            admin: true,
          }),
        },
        NOW,
      ),
    );

    expect(result).toEqual({ kind: "denied", denial: FORBIDDEN });
  });

  test("an ordinary token is unaffected: it still reads and writes", async () => {
    const headers = bearer(personToken());
    expect(answer(await decideAuthorize(call({ headers }), deps, NOW)).kind).toBe("granted");
    expect(
      answer(await decideAuthorize(call({ access: "ACCESS_WRITE", headers }), deps, NOW)).kind,
    ).toBe("granted");
  });
});
