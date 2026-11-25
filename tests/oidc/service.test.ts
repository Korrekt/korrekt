import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { CLIENT_ID, setNextNonce, startServer, stopServer, oidc } from "./fixtures";

beforeAll(startServer);
afterAll(stopServer);

describe("oidc service", () => {
  test("builds an authorization URL with state, nonce and PKCE", async () => {
    const url = new URL(
      await oidc().authorizationUrl({ state: "s", nonce: "n", verifier: "v".repeat(43) }),
    );
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("state")).toBe("s");
    expect(url.searchParams.get("nonce")).toBe("n");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).not.toBe("v".repeat(43));
  });

  test("exchanges a code and maps claims to an identity", async () => {
    setNextNonce("nonce-1");
    const service = oidc();
    const idToken = await service.exchangeCode({ code: "good-code", verifier: "v" });
    const identity = await service.verifyIdToken(idToken, "nonce-1");
    expect(identity).toEqual({
      sub: "user-42",
      login: "octocat",
      name: "Octo Cat",
      email: "octo@example.com",
      groups: ["korrekt:acme:write", "korrekt:acme:read"],
    });
    expect(await service.verifyIdToken(idToken, "wrong")).toBeUndefined();
  });

  test("fails closed when the token endpoint refuses the code", async () => {
    await expect(oidc().exchangeCode({ code: "bad", verifier: "v" })).rejects.toThrow();
  });
});
