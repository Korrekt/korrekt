import { describe, expect, test } from "bun:test";

import { decideAuthorize } from "../../src/enroute/hooks/authorize";
import { mintAccessToken } from "../../src/auth/access-token";
import type { TokenRegistry } from "../../src/store/types";
import { FORBIDDEN, NOW, answer, basic, call, deps } from "./fixtures";

describe("personal access tokens and the Git surface (0069)", () => {
  function opaque(scopes: string[]): { token: string; registry: TokenRegistry } {
    const minted = mintAccessToken({
      name: "git probe",
      sub: "user-8471",
      login: "dana",
      groups: ["korrekt:acme:write"],
      scopes,
      now: NOW,
      expiresAt: NOW + 3600,
    });
    const record = minted.record;
    return {
      token: minted.token,
      registry: {
        create: async () => record,
        get: async () => record,
        findByHash: async (hash) => (hash === minted.hash ? record : undefined),
        listFor: async () => [record],
        revoke: async () => undefined,
        touch: async () => {},
      },
    };
  }

  test("a token without repo may read a public repository as anyone may", async () => {
    const { token: pat, registry } = opaque(["user"]);
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(pat) }),
        deps({ tokens: registry, repoExists: () => true, isPublic: () => true }),
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "granted", repoKey: "acme/widgets", actor: "anonymous" });
  });

  test("a token without repo may not read a private repository, even as a writer", async () => {
    const { token: pat, registry } = opaque(["user"]);
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(pat) }),
        deps({ tokens: registry, repoExists: () => true, isPublic: () => false }),
        NOW,
      ),
    );
    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(FORBIDDEN);
  });

  test("a token without repo may not push to a public repository", async () => {
    const { token: pat, registry } = opaque(["user"]);
    const result = answer(
      await decideAuthorize(
        call({ access: "ACCESS_WRITE", headers: basic(pat) }),
        deps({ tokens: registry, repoExists: () => true, isPublic: () => true }),
        NOW,
      ),
    );
    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(FORBIDDEN);
  });

  test("a token with repo reads a private repository with the account's groups", async () => {
    const { token: pat, registry } = opaque(["repo"]);
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(pat) }),
        deps({ tokens: registry, repoExists: () => true, isPublic: () => false }),
        NOW,
      ),
    );
    expect(result).toEqual({ kind: "granted", repoKey: "acme/widgets", actor: "user-8471" });
  });
});
