import { describe, expect, test } from "bun:test";

import { decideAuthorize, type AuthorizeDeps } from "../src/enroute/hooks/authorize";
import type { AuthorizeCall } from "../src/enroute/hooks/codec";
import { mintToken } from "../src/enroute/hooks/token";
import { mintAccessToken } from "../src/auth/access-token";
import type { TokenRegistry } from "../src/store/types";
import { Reader } from "../src/enroute/hooks/wire";

const SECRET = "test-secret";
const NOW = 1_700_000_000;
const TEXT = new TextDecoder();

/**
 * A tiny reader for the answer, so assertions are about the contract rather
 * than about byte-for-byte equality that any added field would break.
 */
interface Parsed {
  bytes: Map<number, Uint8Array[]>;
  varints: Map<number, number[]>;
}

function parseMessage(bytes: Uint8Array): Parsed {
  const reader = new Reader(bytes);
  const result: Parsed = { bytes: new Map(), varints: new Map() };

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (wire === 2) {
      result.bytes.set(field, [...(result.bytes.get(field) ?? []), reader.bytes()]);
    } else if (wire === 0) {
      result.varints.set(field, [...(result.varints.get(field) ?? []), reader.varint()]);
    } else {
      throw new Error(`unexpected wire type ${wire} for field ${field}`);
    }
  }

  return result;
}

const first = (parsed: Parsed, field: number): Uint8Array | undefined =>
  parsed.bytes.get(field)?.[0];

const asText = (bytes: Uint8Array | undefined): string => (bytes ? TEXT.decode(bytes) : "");

type Answer =
  | { kind: "empty" }
  | { kind: "granted"; repoKey: string; actor: string }
  | { kind: "denied"; denial: number; wwwAuthenticate: string; help: string }
  | { kind: "unknown" };

function answer(bytes: Uint8Array): Answer {
  const authorize = first(parseMessage(bytes), 1);
  if (!authorize) return { kind: "empty" };

  const response = parseMessage(authorize);

  const granted = first(response, 1);
  if (granted) {
    const fields = parseMessage(granted);
    return {
      kind: "granted",
      repoKey: asText(first(parseMessage(first(fields, 1) ?? new Uint8Array()), 1)),
      actor: asText(first(fields, 2)),
    };
  }

  const denied = first(response, 2);
  if (denied) {
    const fields = parseMessage(denied);
    const challenge = parseMessage(first(fields, 2) ?? new Uint8Array());
    return {
      kind: "denied",
      denial: fields.varints.get(1)?.[0] ?? 0,
      wwwAuthenticate: asText(first(challenge, 1)),
      help: asText(first(challenge, 2)),
    };
  }

  return { kind: "unknown" };
}

// Denial codes, from the proto.
const UNAUTHORIZED = 1;
const FORBIDDEN = 2;
const NOT_FOUND = 3;

const token = (overrides: Partial<{ sub: string; groups: string[]; exp: number }> = {}): string =>
  mintToken(
    {
      sub: "user-8471",
      login: "dana",
      groups: ["korrekt:acme:read"],
      exp: NOW + 60,
      ...overrides,
    },
    SECRET,
  );

const basic = (value: string) => [
  {
    name: "authorization",
    value: `Basic ${new TextEncoder().encode(`anyone:${value}`).toBase64()}`,
  },
];

const bearer = (value: string) => [{ name: "authorization", value: `Bearer ${value}` }];

const call = (overrides: Partial<AuthorizeCall> = {}): AuthorizeCall => ({
  kind: "authorize",
  repoPath: "acme/widgets.git",
  access: "ACCESS_READ",
  headers: [],
  ...overrides,
});

const deps = (overrides: Partial<AuthorizeDeps> = {}): AuthorizeDeps => ({
  tokenSecret: SECRET,
  ...overrides,
});

describe("decideAuthorize", () => {
  test("no credential is challenged, with a WWW-Authenticate header", async () => {
    const result = answer(await decideAuthorize(call(), deps(), NOW));

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;

    expect(result.denial).toBe(UNAUTHORIZED);
    // Without this header Git cannot prompt, netrc never engages, and the
    // person behind the client has no way forward.
    expect(result.wwwAuthenticate).toBe('Basic realm="korrekt"');
    expect(result.help).toContain("token");
  });

  test("a public repository is readable without a credential", async () => {
    const result = answer(
      await decideAuthorize(call(), deps({ repoExists: () => true, isPublic: () => true }), NOW),
    );

    // D31: public means anyone, authenticated or not, may clone.
    expect(result).toEqual({
      kind: "granted",
      repoKey: "acme/widgets",
      actor: "anonymous",
    });
  });

  test("a private repository without a credential is challenged, not denied as missing", async () => {
    const result = answer(
      await decideAuthorize(call(), deps({ repoExists: () => true, isPublic: () => false }), NOW),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(UNAUTHORIZED);
    expect(result.wwwAuthenticate).toBe('Basic realm="korrekt"');
  });

  test("an unknown repository answers NOT_FOUND to an anonymous caller", async () => {
    const result = answer(await decideAuthorize(call(), deps({ repoExists: () => false }), NOW));

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(NOT_FOUND);
  });

  test("no credential never writes, even to a public repository", async () => {
    const result = answer(
      await decideAuthorize(
        call({ access: "ACCESS_WRITE" }),
        deps({ repoExists: () => true, isPublic: () => true }),
        NOW,
      ),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(UNAUTHORIZED);
  });

  test("a read token grants read", async () => {
    const result = answer(await decideAuthorize(call({ headers: basic(token()) }), deps(), NOW));

    expect(result).toEqual({
      kind: "granted",
      repoKey: "acme/widgets",
      actor: "user-8471",
    });
  });

  test("Bearer is accepted as well as Basic", async () => {
    const result = answer(await decideAuthorize(call({ headers: bearer(token()) }), deps(), NOW));

    expect(result.kind).toBe("granted");
  });

  test("a read token cannot write", async () => {
    const result = answer(
      await decideAuthorize(call({ access: "ACCESS_WRITE", headers: basic(token()) }), deps(), NOW),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(FORBIDDEN);
  });

  test("a write token grants write, and read with it", async () => {
    const write = basic(token({ groups: ["korrekt:acme:write"] }));

    expect(
      answer(await decideAuthorize(call({ access: "ACCESS_WRITE", headers: write }), deps(), NOW))
        .kind,
    ).toBe("granted");
    expect(
      answer(await decideAuthorize(call({ access: "ACCESS_READ", headers: write }), deps(), NOW))
        .kind,
    ).toBe("granted");
  });

  // D44: the next fetch would rewind a branch a push had moved, so the refusal has to
  // happen here — accepting the push and discarding the commit later deletes work quietly.
  test("a push to a mirrored repository is refused and names the upstream", async () => {
    const write = basic(token({ groups: ["korrekt:acme:write"] }));
    const mirrored = deps({
      mirrorUpstream: (key) =>
        key === "acme/widgets" ? "https://example.com/acme/widgets.git" : undefined,
    });

    const result = answer(
      await decideAuthorize(call({ access: "ACCESS_WRITE", headers: write }), mirrored, NOW),
    );
    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(FORBIDDEN);
    expect(result.help).toContain("read-only mirror of https://example.com/acme/widgets.git");

    // Reading a mirror is what a client does with one, so it is untouched.
    expect(
      answer(await decideAuthorize(call({ access: "ACCESS_READ", headers: write }), mirrored, NOW))
        .kind,
    ).toBe("granted");
  });

  test("another owner's group grants nothing", async () => {
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(token({ groups: ["korrekt:globex:write"] })) }),
        deps(),
        NOW,
      ),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(FORBIDDEN);
  });

  test("the resolved access decides, so a Korrekt-managed group can refuse a claim (D36)", async () => {
    // The token still carries korrekt:acme:write, and the store says acme opted out of
    // the IdP entirely. The Git path must agree with the rest of the app.
    const write = basic(token({ groups: ["korrekt:acme:write"] }));
    const storeSaysNo = () => ({
      writes: new Set<string>(),
      reads: new Set<string>(),
      admin: false,
    });

    const denied = answer(
      await decideAuthorize(
        call({ access: "ACCESS_WRITE", headers: write }),
        deps({ accessFor: storeSaysNo }),
        NOW,
      ),
    );
    expect(denied.kind).toBe("denied");

    const granted = answer(
      await decideAuthorize(
        call({ access: "ACCESS_WRITE", headers: write }),
        deps({
          accessFor: () => ({
            writes: new Set(["acme"]),
            reads: new Set(["acme"]),
            admin: false,
          }),
        }),
        NOW,
      ),
    );
    expect(granted.kind).toBe("granted");
  });

  test("an unspecified access is refused rather than guessed at", async () => {
    const result = answer(
      await decideAuthorize(
        call({
          access: "ACCESS_UNSPECIFIED",
          headers: basic(token({ groups: ["korrekt:acme:write"] })),
        }),
        deps(),
        NOW,
      ),
    );

    expect(result.kind).toBe("denied");
  });

  test("an expired token is challenged like a missing one", async () => {
    const result = answer(
      await decideAuthorize(call({ headers: basic(token({ exp: NOW - 1 })) }), deps(), NOW),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(UNAUTHORIZED);
  });

  test("a missing token secret refuses everyone", async () => {
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(token()) }),
        deps({ tokenSecret: undefined }),
        NOW,
      ),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(UNAUTHORIZED);
    expect(result.help).toContain("no token secret");
  });

  test("a repository the registry does not know is NOT_FOUND, not FORBIDDEN", async () => {
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(token({ groups: ["korrekt:acme:write"] })) }),
        deps({ repoExists: () => false }),
        NOW,
      ),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(NOT_FOUND);
  });

  test("a repository the registry knows is granted", async () => {
    const result = answer(
      await decideAuthorize(
        call({ headers: basic(token({ groups: ["korrekt:acme:write"] })) }),
        deps({ repoExists: (key) => key === "acme/widgets" }),
        NOW,
      ),
    );

    expect(result.kind).toBe("granted");
  });

  test("both URL spellings resolve to one repository key", async () => {
    for (const repoPath of [
      "acme/widgets",
      "/acme/widgets",
      "acme/widgets.git",
      "/acme/widgets.git",
    ]) {
      const result = answer(
        await decideAuthorize(call({ repoPath, headers: basic(token()) }), deps(), NOW),
      );

      expect(result.kind).toBe("granted");
      if (result.kind !== "granted") return;
      expect(result.repoKey).toBe("acme/widgets");
    }
  });

  test("a non-Basic, non-Bearer scheme is not a credential", async () => {
    const result = answer(
      await decideAuthorize(
        call({ headers: [{ name: "authorization", value: 'Digest username="x"' }] }),
        deps(),
        NOW,
      ),
    );

    expect(result.kind).toBe("denied");
    if (result.kind !== "denied") return;
    expect(result.denial).toBe(UNAUTHORIZED);
  });
});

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
