import { type AuthorizeDeps } from "../../src/enroute/hooks/authorize";
import type { AuthorizeCall } from "../../src/enroute/hooks/codec";
import { mintToken } from "../../src/enroute/hooks/token";
import { Reader } from "../../src/enroute/hooks/wire";

export const SECRET = "test-secret";
export const NOW = 1_700_000_000;
export const TEXT = new TextDecoder();

/**
 * A tiny reader for the answer, so assertions are about the contract rather
 * than about byte-for-byte equality that any added field would break.
 */
export interface Parsed {
  bytes: Map<number, Uint8Array[]>;
  varints: Map<number, number[]>;
}

export function parseMessage(bytes: Uint8Array): Parsed {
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

export const first = (parsed: Parsed, field: number): Uint8Array | undefined =>
  parsed.bytes.get(field)?.[0];

export const asText = (bytes: Uint8Array | undefined): string => (bytes ? TEXT.decode(bytes) : "");

export type Answer =
  | { kind: "empty" }
  | { kind: "granted"; repoKey: string; actor: string }
  | { kind: "denied"; denial: number; wwwAuthenticate: string; help: string }
  | { kind: "unknown" };

export function answer(bytes: Uint8Array): Answer {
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
export const UNAUTHORIZED = 1;
export const FORBIDDEN = 2;
export const NOT_FOUND = 3;

export const token = (
  overrides: Partial<{ sub: string; groups: string[]; exp: number }> = {},
): string =>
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

export const basic = (value: string) => [
  {
    name: "authorization",
    value: `Basic ${new TextEncoder().encode(`anyone:${value}`).toBase64()}`,
  },
];

export const bearer = (value: string) => [{ name: "authorization", value: `Bearer ${value}` }];

export const call = (overrides: Partial<AuthorizeCall> = {}): AuthorizeCall => ({
  kind: "authorize",
  repoPath: "acme/widgets.git",
  access: "ACCESS_READ",
  headers: [],
  ...overrides,
});

export const deps = (overrides: Partial<AuthorizeDeps> = {}): AuthorizeDeps => ({
  tokenSecret: SECRET,
  ...overrides,
});
