import { describe, expect, test } from "bun:test";

import { mintToken, verifyToken } from "../../src/enroute/hooks/token";
import { NOW, OWN_REPO, SECRET } from "./fixtures";

describe("the runner claim's shape", () => {
  const claims = (runner: unknown) =>
    verifyToken(
      mintToken(
        {
          sub: "runner:x",
          login: "runner-test",
          groups: [],
          runner,
          exp: NOW + 3600,
          iat: NOW,
          jti: crypto.randomUUID(),
        } as never,
        SECRET,
      ),
      SECRET,
      NOW,
    );

  test("a well-formed claim survives verification", async () => {
    expect((await claims({ repo: OWN_REPO })).ok).toBe(true);
  });

  test("an unparseable claim costs the token its validity, never widening it", async () => {
    for (const runner of [
      "acme/widgets",
      {},
      { repo: "" },
      { repo: "widgets" },
      { repo: "acme/widgets/extra" },
      { repo: "../etc" },
      { repo: "*/*" },
      { repo: OWN_REPO, admin: true },
      null,
    ]) {
      expect((await claims(runner)).ok).toBe(false);
    }
  });

  test("a runner credential carrying groups is not a credential at all", async () => {
    // Groups would mean write access to a group; a worker is not a person (D43).
    const both = mintToken(
      {
        sub: "runner:x",
        login: "runner-test",
        groups: ["korrekt:admin"],
        runner: { repo: OWN_REPO },
        exp: NOW + 3600,
        iat: NOW,
        jti: crypto.randomUUID(),
      },
      SECRET,
    );
    expect((await verifyToken(both, SECRET, NOW)).ok).toBe(false);
  });
});
